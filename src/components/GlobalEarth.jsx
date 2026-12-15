import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { feature } from "topojson-client";
import countriesTopo from "world-atlas/countries-110m.json";
import {
  buildCountryBorderPositions,
  buildCountryIndex,
  buildEarthTextures,
  buildGraticulePositions,
  findCountryAt,
  latLonToVector3,
  vector3ToLatLon,
} from "../globe/geoUtils";
import {
  buildTileUrl,
  getVisibleGibsTiles,
  GibsTileCache,
} from "../globe/gibsClient";
import { SATELLITE_LAYERS } from "../globe/layerRegistry";

const DEG2RAD = Math.PI / 180;
const RISK_HEX = {
  LOW: 0x3fb27f,
  MEDIUM: 0xe8b73a,
  HIGH: 0xe5484d,
};
const DEFAULT_VIEW = { lat: 20, lon: 65, distance: 2.55 };

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function getOrCreateTileGeometry(geomCache, z, row, col, bounds, radius) {
  const gKey = `${z}:${row}:${col}:${radius.toFixed(4)}`;
  let geom = geomCache.get(gKey);
  if (!geom) {
    const phiStart = (bounds.west + 180) * DEG2RAD;
    const phiLength = Math.max(1e-4, (bounds.east - bounds.west) * DEG2RAD);
    const thetaStart = (90 - bounds.north) * DEG2RAD;
    const thetaLength = Math.max(1e-4, (bounds.north - bounds.south) * DEG2RAD);
    geom = new THREE.SphereGeometry(radius, 14, 10, phiStart, phiLength, thetaStart, thetaLength);
    geomCache.set(gKey, geom);
  }
  return geom;
}

const GlobalEarth = forwardRef(function GlobalEarth(
  {
    stations,
    layers,
    opacities,
    observationDate,
    layerAvailability,
    selectedLocation,
    onCountriesReady,
    onSelectLocation,
    onHoverCoord,
    onTileStatusChange,
  },
  ref
) {
  const containerRef = useRef(null);
  const stateRef = useRef({
    camera: null,
    controls: null,
    flyAnim: null,
    borderLines: null,
    graticuleLines: null,
    stationGroup: null,
    selectionGroup: null,
    satelliteRoot: null,
    layerGroups: new Map(),
    tileCache: null,
    geomCache: new Map(),
    countries: [],
    syncTiles: null,
  });

  const propsRef = useRef({
    layers,
    opacities,
    observationDate,
    layerAvailability,
  });
  propsRef.current = { layers, opacities, observationDate, layerAvailability };

  const callbacksRef = useRef({
    onSelectLocation,
    onHoverCoord,
    onCountriesReady,
    onTileStatusChange,
  });
  callbacksRef.current = {
    onSelectLocation,
    onHoverCoord,
    onCountriesReady,
    onTileStatusChange,
  };

  const [webglError, setWebglError] = useState("");
  const [isFullscreen, setIsFullscreen] = useState(false);

  const flyTo = (lat, lon, distance = 1.95, duration = 750) => {
    const s = stateRef.current;
    if (!s.camera || !s.controls) return;
    const endPos = latLonToVector3(lat, lon, distance);
    s.flyAnim = {
      startTime: performance.now(),
      duration,
      startPos: s.camera.position.clone(),
      endPos,
      startTarget: s.controls.target.clone(),
      endTarget: new THREE.Vector3(0, 0, 0),
    };
  };

  useImperativeHandle(ref, () => ({
    flyTo,
    resetView: () => flyTo(DEFAULT_VIEW.lat, DEFAULT_VIEW.lon, DEFAULT_VIEW.distance, 750),
    zoomBy: (factor) => {
      const s = stateRef.current;
      if (!s.camera || !s.controls) return;
      s.flyAnim = null;
      const offset = s.camera.position.clone().sub(s.controls.target);
      const nextLen = Math.max(1.25, Math.min(4.2, offset.length() * factor));
      offset.setLength(nextLen);
      s.camera.position.copy(s.controls.target).add(offset);
      s.controls.update();
    },
    toggleFullscreen: () => {
      const el = containerRef.current?.closest(".globe-viewport") || containerRef.current;
      if (!el) return;
      if (document.fullscreenElement === el) {
        document.exitFullscreen?.();
      } else {
        el.requestFullscreen?.().catch(() => {});
      }
    },
    refreshTiles: () => stateRef.current.syncTiles?.(true),
    isFullscreen,
  }));

  useEffect(() => {
    const onFsChange = () => {
      const target = containerRef.current?.closest(".globe-viewport") || containerRef.current;
      setIsFullscreen(Boolean(target && document.fullscreenElement === target));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const testCanvas = document.createElement("canvas");
    const gl = testCanvas.getContext("webgl2") || testCanvas.getContext("webgl");
    if (!gl) {
      setWebglError("WebGL is unavailable in this browser. Enable hardware acceleration or WebGL to view the 3D globe.");
      return undefined;
    }

    const countriesGeoJson = feature(countriesTopo, countriesTopo.objects.countries);
    const countryEntries = buildCountryIndex(countriesGeoJson);
    stateRef.current.countries = countryEntries;
    callbacksRef.current.onCountriesReady?.(countryEntries);

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 560;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.05, 100);
    camera.position.copy(latLonToVector3(DEFAULT_VIEW.lat, DEFAULT_VIEW.lon, DEFAULT_VIEW.distance));

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      setWebglError("Unable to initialize 3D WebGL context.");
      return undefined;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(width, height);
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.enablePan = true;
    controls.screenSpacePanning = true;
    controls.minDistance = 1.25;
    controls.maxDistance = 4.2;
    controls.rotateSpeed = 0.55;
    controls.zoomSpeed = 0.75;
    controls.panSpeed = 0.55;

    const cancelFly = () => {
      stateRef.current.flyAnim = null;
    };
    controls.addEventListener("start", cancelFly);

    stateRef.current.camera = camera;
    stateRef.current.controls = controls;

    // Lighting
    const hemiLight = new THREE.HemisphereLight(0xa8d1ff, 0x1b2b3d, 1.15);
    scene.add(hemiLight);
    const sunLight = new THREE.DirectionalLight(0xeef6ff, 1.55);
    sunLight.position.set(5, 2.5, 4);
    scene.add(sunLight);

    // Starfield
    const starPositions = new Float32Array(550 * 3);
    for (let i = 0; i < 550; i++) {
      const r = 16 + Math.random() * 12;
      const theta = Math.acos(2 * Math.random() - 1);
      const phi = Math.random() * Math.PI * 2;
      starPositions[i * 3] = r * Math.sin(theta) * Math.cos(phi);
      starPositions[i * 3 + 1] = r * Math.cos(theta);
      starPositions[i * 3 + 2] = r * Math.sin(theta) * Math.sin(phi);
    }
    const starGeom = new THREE.BufferGeometry();
    starGeom.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
    const starMat = new THREE.PointsMaterial({ color: 0x8b949e, size: 0.06, sizeAttenuation: true });
    const stars = new THREE.Points(starGeom, starMat);
    scene.add(stars);

    // Base procedural vector Earth sphere (R = 1.0)
    const { colorTexture, specularTexture } = buildEarthTextures(countriesGeoJson);
    const earthGeom = new THREE.SphereGeometry(1, 64, 48);
    const earthMat = new THREE.MeshPhongMaterial({
      map: colorTexture,
      specularMap: specularTexture,
      specular: new THREE.Color(0x2d5a80),
      shininess: 14,
    });
    const earthMesh = new THREE.Mesh(earthGeom, earthMat);
    scene.add(earthMesh);

    // Satellite GIBS tiles container (R = 1.001 .. 1.004)
    const satelliteRoot = new THREE.Group();
    scene.add(satelliteRoot);
    stateRef.current.satelliteRoot = satelliteRoot;
    const layerGroups = new Map();
    SATELLITE_LAYERS.forEach((layer) => {
      const grp = new THREE.Group();
      satelliteRoot.add(grp);
      layerGroups.set(layer.id, grp);
    });
    stateRef.current.layerGroups = layerGroups;

    const tileCache = new GibsTileCache(72);
    stateRef.current.tileCache = tileCache;

    // Atmospheric Fresnel rim glow
    const atmosGeom = new THREE.SphereGeometry(1.045, 48, 36);
    const atmosMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        varying vec3 vNormal;
        void main() {
          vNormal = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vNormal;
        void main() {
          float intensity = pow(0.68 - dot(vNormal, vec3(0.0, 0.0, 1.0)), 3.2);
          gl_FragColor = vec4(0.22, 0.65, 0.95, 1.0) * intensity * 0.65;
        }
      `,
    });
    const atmosMesh = new THREE.Mesh(atmosGeom, atmosMat);
    scene.add(atmosMesh);

    // Graticule layer above satellite patches
    const gratGeom = new THREE.BufferGeometry();
    gratGeom.setAttribute("position", new THREE.BufferAttribute(buildGraticulePositions(1.005, 15), 3));
    const gratMat = new THREE.LineBasicMaterial({ color: 0x58a6ff, transparent: true, opacity: 0.16 });
    const graticuleLines = new THREE.LineSegments(gratGeom, gratMat);
    scene.add(graticuleLines);
    stateRef.current.graticuleLines = graticuleLines;

    // Country borders above satellite patches
    const borderGeom = new THREE.BufferGeometry();
    borderGeom.setAttribute("position", new THREE.BufferAttribute(buildCountryBorderPositions(countriesTopo, 1.006), 3));
    const borderMat = new THREE.LineBasicMaterial({ color: 0x58a6ff, transparent: true, opacity: 0.45 });
    const borderLines = new THREE.LineSegments(borderGeom, borderMat);
    scene.add(borderLines);
    stateRef.current.borderLines = borderLines;

    // Station markers
    const stationGroup = new THREE.Group();
    scene.add(stationGroup);
    stateRef.current.stationGroup = stationGroup;

    // Selection beacon
    const selectionGroup = new THREE.Group();
    selectionGroup.visible = false;
    const selDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.015, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0x58a6ff })
    );
    const selRing = new THREE.Mesh(
      new THREE.RingGeometry(0.023, 0.034, 32),
      new THREE.MeshBasicMaterial({ color: 0x22d3ee, side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
    );
    selectionGroup.add(selDot, selRing);
    scene.add(selectionGroup);
    stateRef.current.selectionGroup = selectionGroup;

    // Dynamic GIBS tile sync
    let syncGen = 0;
    const layerStateTracker = new Map();

    const clearLayerMeshes = (grp) => {
      while (grp.children.length > 0) {
        const mesh = grp.children.pop();
        mesh.material?.dispose();
      }
    };

    const emitTileStatus = () => {
      const summary = {};
      for (const [lid, info] of layerStateTracker.entries()) {
        summary[lid] = { ...info };
      }
      callbacksRef.current.onTileStatusChange?.(summary);
    };

    const syncTiles = (forceClear = false) => {
      syncGen += 1;
      const myGen = syncGen;
      const { layers: curLayers, opacities: curOpacities, observationDate: dateStr, layerAvailability: avail } =
        propsRef.current;

      const wantedInFlight = new Set();

      SATELLITE_LAYERS.forEach((layer, layerIdx) => {
        const grp = layerGroups.get(layer.id);
        if (!grp) return;

        if (!curLayers[layer.id] || !dateStr) {
          clearLayerMeshes(grp);
          layerStateTracker.delete(layer.id);
          return;
        }

        const layerAvail = avail?.[layer.id];
        if (layer.minDate && dateStr < layer.minDate) {
          clearLayerMeshes(grp);
          layerStateTracker.set(layer.id, {
            status: "unavailable",
            date: dateStr,
            latestDate: layerAvail?.latestDate || null,
            loaded: 0,
            total: 0,
            failed: 0,
            error: `No ${layer.name} observations for ${dateStr} (archive begins ${layer.minDate}).`,
          });
          return;
        }
        if (layerAvail?.latestDate && dateStr > layerAvail.latestDate) {
          clearLayerMeshes(grp);
          layerStateTracker.set(layer.id, {
            status: "unavailable",
            date: dateStr,
            latestDate: layerAvail.latestDate,
            loaded: 0,
            total: 0,
            failed: 0,
            error: `No ${layer.name} observations for ${dateStr} (latest published: ${layerAvail.latestDate}).`,
          });
          return;
        }

        if (forceClear) {
          clearLayerMeshes(grp);
        }

        const visible = getVisibleGibsTiles(camera.position, layer.maxZoom, 12);
        const radius = layer.isBaseSatellite ? 1.0012 : 1.002 + layerIdx * 0.0005;
        const opacity = curOpacities[layer.id] ?? layer.defaultOpacity ?? 0.85;
        const desiredKeys = new Set();

        for (const tile of visible) {
          const key = `${layer.id}|${dateStr}|${tile.z}|${tile.row}|${tile.col}`;
          desiredKeys.add(key);
          wantedInFlight.add(key);
        }

        // Immediately drop meshes from older dates; keep current-date lower-zoom meshes until replaced or out of active zoom
        for (let idx = grp.children.length - 1; idx >= 0; idx--) {
          const m = grp.children[idx];
          if (m.userData.date !== dateStr || (m.userData.z === visible[0]?.z && !desiredKeys.has(m.userData.key))) {
            grp.remove(m);
            m.material?.dispose();
          }
        }

        const tracker = {
          status: "loading",
          date: dateStr,
          zoom: visible[0]?.z ?? 1,
          loaded: 0,
          total: visible.length,
          failed: 0,
          fetchedAt: null,
          error: "",
        };
        layerStateTracker.set(layer.id, tracker);

        visible.forEach((tile) => {
          const key = `${layer.id}|${dateStr}|${tile.z}|${tile.row}|${tile.col}`;
          const alreadyRendered = grp.children.some((m) => m.userData.key === key);
          if (alreadyRendered) {
            tracker.loaded += 1;
            if (tracker.loaded === tracker.total) tracker.status = "ok";
            return;
          }

          const cached = tileCache.get(key);
          if (cached) {
            const geom = getOrCreateTileGeometry(stateRef.current.geomCache, tile.z, tile.row, tile.col, tile, radius);
            const mat = new THREE.MeshBasicMaterial({
              map: cached.texture,
              transparent: true,
              opacity,
              depthWrite: false,
            });
            const mesh = new THREE.Mesh(geom, mat);
            mesh.renderOrder = layerIdx + 1;
            mesh.userData = { key, date: dateStr, z: tile.z };
            grp.add(mesh);
            tracker.loaded += 1;
            tracker.fetchedAt = cached.fetchedAt;
            if (tracker.loaded === tracker.total) tracker.status = "ok";
            return;
          }

          const url = buildTileUrl(layer, dateStr, tile.z, tile.row, tile.col, false);
          tileCache
            .loadTile(key, url, tile)
            .catch(async (err) => {
              if (err.name === "AbortError") throw err;
              if (layer.fallbackGibsId && (err.status === 400 || err.status === 404)) {
                const fbUrl = buildTileUrl(layer, dateStr, tile.z, tile.row, tile.col, true);
                return tileCache.loadTile(key, fbUrl, tile);
              }
              throw err;
            })
            .then((entry) => {
              if (myGen !== syncGen) return;
              const curProps = propsRef.current;
              if (!curProps.layers[layer.id] || curProps.observationDate !== dateStr) return;
              if (grp.children.some((m) => m.userData.key === key)) return;

              const geom = getOrCreateTileGeometry(stateRef.current.geomCache, tile.z, tile.row, tile.col, tile, radius);
              const mat = new THREE.MeshBasicMaterial({
                map: entry.texture,
                transparent: true,
                opacity: curProps.opacities[layer.id] ?? layer.defaultOpacity ?? 0.85,
                depthWrite: false,
              });
              const mesh = new THREE.Mesh(geom, mat);
              mesh.renderOrder = layerIdx + 1;
              mesh.userData = { key, date: dateStr, z: tile.z };
              grp.add(mesh);

              // Remove lower-zoom fallback tiles once replacement tiles appear
              for (let idx = grp.children.length - 1; idx >= 0; idx--) {
                const m = grp.children[idx];
                if (m.userData.z !== tile.z && m.userData.date === dateStr) {
                  // Only prune lower zoom once at least half of target zoom tiles are ready
                  const targetCount = grp.children.filter((c) => c.userData.z === tile.z).length;
                  if (targetCount >= Math.max(1, Math.floor(visible.length * 0.75))) {
                    grp.remove(m);
                    m.material?.dispose();
                  }
                }
              }

              tracker.loaded += 1;
              tracker.fetchedAt = entry.fetchedAt;
              if (tracker.loaded + tracker.failed >= tracker.total) {
                tracker.status = tracker.loaded > 0 ? "ok" : "error";
              }
              emitTileStatus();
            })
            .catch((err) => {
              if (err?.name === "AbortError" || myGen !== syncGen) return;
              tracker.failed += 1;
              tracker.error = err?.status === 400 || err?.status === 404
                ? `Unavailable on ${dateStr} (${err.status})`
                : `Network error loading GIBS tile (${err?.message || "failed"})`;
              if (tracker.loaded + tracker.failed >= tracker.total) {
                tracker.status = tracker.loaded > 0 ? "partial" : err?.status === 400 || err?.status === 404 ? "unavailable" : "error";
              }
              emitTileStatus();
            });
        });
      });

      tileCache.abortInactive(wantedInFlight);
      emitTileStatus();
    };

    stateRef.current.syncTiles = syncTiles;

    let syncTimer = 0;
    const scheduleSync = () => {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        syncTimer = 0;
        syncTiles(false);
      }, 140);
    };
    controls.addEventListener("change", scheduleSync);

    // Raycasting (click vs drag)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downPos = null;

    const toNdc = (evt) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((evt.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((evt.clientY - rect.top) / rect.height) * 2 + 1;
    };

    const onPointerDown = (evt) => {
      downPos = { x: evt.clientX, y: evt.clientY };
    };

    const onPointerMove = (evt) => {
      if (!callbacksRef.current.onHoverCoord) return;
      toNdc(evt);
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObject(earthMesh, false);
      if (hits.length > 0) {
        callbacksRef.current.onHoverCoord(vector3ToLatLon(hits[0].point));
      } else {
        callbacksRef.current.onHoverCoord(null);
      }
    };

    const onPointerUp = (evt) => {
      if (!downPos) return;
      const dist = Math.hypot(evt.clientX - downPos.x, evt.clientY - downPos.y);
      downPos = null;
      if (dist > 5) return;

      toNdc(evt);
      raycaster.setFromCamera(pointer, camera);

      if (stationGroup.visible && stationGroup.children.length > 0) {
        const stHits = raycaster.intersectObjects(stationGroup.children, false);
        const hitStation = stHits.find((h) => h.object.userData?.station)?.object.userData.station;
        if (hitStation) {
          callbacksRef.current.onSelectLocation?.({
            kind: "River Station",
            name: hitStation.name,
            country: `${hitStation.river} Basin, India`,
            lat: hitStation.lat,
            lon: hitStation.lon,
            station: hitStation,
          });
          flyTo(hitStation.lat, hitStation.lon, 1.78, 750);
          return;
        }
      }

      const earthHits = raycaster.intersectObject(earthMesh, false);
      if (earthHits.length > 0) {
        const { lat, lon } = vector3ToLatLon(earthHits[0].point);
        const country = findCountryAt(lat, lon, countryEntries);
        callbacksRef.current.onSelectLocation?.({
          kind: country === "Ocean / International Waters" ? "Marine Coordinate" : "Earth Location",
          name: country,
          country,
          lat,
          lon,
        });
        flyTo(lat, lon, Math.min(camera.position.length(), 2.15), 650);
      }
    };

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerup", onPointerUp);

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = entry.contentRect.width;
        const h = entry.contentRect.height;
        if (w > 0 && h > 0) {
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
        }
      }
    });
    resizeObserver.observe(container);

    let rafId = 0;
    const animate = () => {
      if (document.hidden) {
        rafId = 0;
        return;
      }
      rafId = requestAnimationFrame(animate);

      const anim = stateRef.current.flyAnim;
      if (anim) {
        const t = Math.min(1, (performance.now() - anim.startTime) / anim.duration);
        const k = easeInOutCubic(t);
        const startDir = anim.startPos.clone().normalize();
        const endDir = anim.endPos.clone().normalize();
        const startDist = anim.startPos.length();
        const endDist = anim.endPos.length();
        const distNow = startDist + (endDist - startDist) * k;

        const qStart = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), startDir);
        const qEnd = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), endDir);
        const qNow = qStart.slerp(qEnd, k);
        const dirNow = new THREE.Vector3(0, 0, 1).applyQuaternion(qNow).multiplyScalar(distNow);

        camera.position.copy(dirNow);
        controls.target.lerpVectors(anim.startTarget, anim.endTarget, k);
        if (t >= 1) stateRef.current.flyAnim = null;
      }

      controls.update();
      renderer.render(scene, camera);
    };

    const onVisibility = () => {
      if (!document.hidden && !rafId) {
        animate();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    animate();
    syncTiles(false);

    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      if (rafId) cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVisibility);
      resizeObserver.disconnect();
      controls.removeEventListener("start", cancelFly);
      controls.removeEventListener("change", scheduleSync);
      controls.dispose();
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);

      tileCache.dispose();
      for (const grp of layerGroups.values()) {
        clearLayerMeshes(grp);
      }
      for (const geom of stateRef.current.geomCache.values()) {
        geom.dispose();
      }
      stateRef.current.geomCache.clear();

      colorTexture.dispose();
      specularTexture.dispose();
      earthGeom.dispose();
      earthMat.dispose();
      atmosGeom.dispose();
      atmosMat.dispose();
      gratGeom.dispose();
      gratMat.dispose();
      borderGeom.dispose();
      borderMat.dispose();
      starGeom.dispose();
      starMat.dispose();
      selDot.geometry.dispose();
      selDot.material.dispose();
      selRing.geometry.dispose();
      selRing.material.dispose();

      stationGroup.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) obj.material.dispose();
      });

      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  // Sync vector & satellite layers on state/date/availability change
  useEffect(() => {
    const s = stateRef.current;
    if (s.borderLines) s.borderLines.visible = Boolean(layers.country_borders);
    if (s.graticuleLines) s.graticuleLines.visible = Boolean(layers.graticule);
    if (s.stationGroup) s.stationGroup.visible = Boolean(layers.river_stations);
    s.syncTiles?.(false);
  }, [layers, observationDate, layerAvailability]);

  // Sync opacity immediately without re-fetching tiles
  useEffect(() => {
    for (const [layerId, grp] of stateRef.current.layerGroups.entries()) {
      const nextOp = opacities[layerId];
      if (nextOp === undefined) continue;
      for (const mesh of grp.children) {
        if (mesh.material) {
          mesh.material.opacity = nextOp;
        }
      }
    }
  }, [opacities]);

  // Rebuild 6 river station markers when stations update
  useEffect(() => {
    const group = stateRef.current.stationGroup;
    if (!group) return;
    while (group.children.length > 0) {
      const child = group.children.pop();
      child.geometry?.dispose();
      child.material?.dispose();
    }

    const sphereGeo = new THREE.SphereGeometry(0.017, 16, 12);
    const ringGeo = new THREE.RingGeometry(0.023, 0.032, 24);

    for (const st of stations) {
      const hex = RISK_HEX[st.latest?.risk_level] || 0x8fa3bb;
      const pos = latLonToVector3(st.lat, st.lon, 1.012);
      const normal = pos.clone().normalize();

      const dot = new THREE.Mesh(sphereGeo.clone(), new THREE.MeshBasicMaterial({ color: hex }));
      dot.position.copy(pos);
      dot.userData = { station: st };

      const ring = new THREE.Mesh(
        ringGeo.clone(),
        new THREE.MeshBasicMaterial({ color: hex, side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
      );
      ring.position.copy(latLonToVector3(st.lat, st.lon, 1.009));
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      ring.userData = { station: st };

      group.add(dot, ring);
    }
    sphereGeo.dispose();
    ringGeo.dispose();
  }, [stations]);

  // Sync selected location beacon
  useEffect(() => {
    const sel = stateRef.current.selectionGroup;
    if (!sel) return;
    if (!selectedLocation) {
      sel.visible = false;
      return;
    }
    const { lat, lon } = selectedLocation;
    const pos = latLonToVector3(lat, lon, 1.015);
    const normal = pos.clone().normalize();
    const [dot, ring] = sel.children;
    dot.position.copy(pos);
    ring.position.copy(latLonToVector3(lat, lon, 1.01));
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    sel.visible = true;
  }, [selectedLocation]);

  if (webglError) {
    return (
      <div className="globe-fallback">
        <p>{webglError}</p>
      </div>
    );
  }

  return <div ref={containerRef} className="globe-canvas-host" aria-label="Interactive 3D Earth Globe" />;
});

export default GlobalEarth;
