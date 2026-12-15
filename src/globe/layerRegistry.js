/**
 * Modular layer registry for DelugeCorp V4 Global Intelligence.
 * Phase 1: Base vector boundaries, 6 DelugeCorp river stations, coordinate graticule.
 * Phase 2: Verified public NASA GIBS WMTS EPSG:4326 satellite & environmental observation layers.
 */

export const GLOBE_LAYERS = [
  {
    id: "nasa_gibs_imagery",
    name: "True-Color Satellite Imagery",
    category: "Optical Imagery",
    phase: 2,
    implemented: true,
    defaultVisible: true,
    isBaseSatellite: true,
    defaultOpacity: 0.92,
    gibsId: "VIIRS_NOAA20_CorrectedReflectance_TrueColor",
    fallbackGibsId: "MODIS_Aqua_CorrectedReflectance_TrueColor",
    tileMatrixSet: "250m",
    format: "jpeg",
    maxZoom: 4,
    minDate: "2018-03-14",
    cadence: "Daily (P1D)",
    latencyLabel: "~3–6h orbital pass latency",
    refreshIntervalMs: 15 * 60 * 1000,
    source: "NASA GIBS · VIIRS NOAA-20",
    description: "Daily corrected reflectance RGB optical imagery (affected by cloud cover and solar illumination).",
    legend: {
      title: "Corrected Reflectance",
      units: "Optical RGB",
      type: "categorical",
      items: [
        { label: "Vegetation / Land", color: "#2d5a32" },
        { label: "Arid / Bare Soil", color: "#9d8562" },
        { label: "Clouds / Snow", color: "#dce6f2" },
        { label: "Deep Ocean", color: "#0c223d" },
      ],
    },
  },
  {
    id: "gpm_rainfall",
    name: "Precipitation Rate (GPM IMERG)",
    category: "Atmosphere",
    phase: 2,
    implemented: true,
    defaultVisible: false,
    isBaseSatellite: false,
    defaultOpacity: 0.82,
    gibsId: "IMERG_Precipitation_Rate",
    tileMatrixSet: "2km",
    format: "png",
    maxZoom: 3,
    minDate: "2000-06-01",
    cadence: "Daily (P1D)",
    latencyLabel: "~1 day processing latency",
    refreshIntervalMs: 15 * 60 * 1000,
    source: "NASA GIBS · GPM IMERG",
    description: "Multi-satellite surface precipitation rate retrieval.",
    legend: {
      title: "Precipitation Rate",
      units: "mm/hr",
      type: "gradient",
      gradient: "linear-gradient(90deg, #00764e 0%, #45c000 28%, #ff980f 55%, #da0000 82%, #330000 100%)",
      ticks: ["0.1", "0.5", "2.5", "11+", "53+ mm/hr"],
    },
  },
  {
    id: "cloud_cover",
    name: "Cloud Fraction (MODIS Aqua)",
    category: "Atmosphere",
    phase: 2,
    implemented: true,
    defaultVisible: false,
    isBaseSatellite: false,
    defaultOpacity: 0.72,
    gibsId: "MODIS_Aqua_Cloud_Fraction_Day",
    tileMatrixSet: "2km",
    format: "png",
    maxZoom: 3,
    minDate: "2002-07-03",
    cadence: "Daily (P1D)",
    latencyLabel: "~3–6h daytime pass latency",
    refreshIntervalMs: 15 * 60 * 1000,
    source: "NASA GIBS · MODIS Aqua",
    description: "Daytime cloud mask fraction indicating optical occlusion.",
    legend: {
      title: "Cloud Fraction",
      units: "%",
      type: "gradient",
      gradient: "linear-gradient(90deg, #660077 0%, #0000ff 25%, #00dc00 50%, #bb8806 75%, #ff0005 100%)",
      ticks: ["0%", "25%", "50%", "75%", "100%"],
    },
  },
  {
    id: "smap_soil_moisture",
    name: "Surface Soil Moisture (SMAP L4)",
    category: "Land Surface",
    phase: 2,
    implemented: true,
    defaultVisible: false,
    isBaseSatellite: false,
    defaultOpacity: 0.78,
    gibsId: "SMAP_L4_Analyzed_Surface_Soil_Moisture",
    tileMatrixSet: "2km",
    format: "png",
    maxZoom: 3,
    minDate: "2015-03-31",
    cadence: "Daily 12z (P1D)",
    latencyLabel: "~2–3 day science latency",
    refreshIntervalMs: 60 * 60 * 1000,
    source: "NASA GIBS · SMAP L4",
    description: "Modeled surface soil moisture (0–5 cm) indicating basin saturation.",
    legend: {
      title: "Volumetric Soil Moisture",
      units: "m³/m³",
      type: "gradient",
      gradient: "linear-gradient(90deg, #ffa200 0%, #82c100 33%, #00ffff 60%, #0000b7 85%, #505050 100%)",
      ticks: ["0.00", "0.17", "0.35", "0.53", "0.70+ m³/m³"],
    },
  },
  {
    id: "flood_extent",
    name: "Flood Water Detection (3-Day)",
    category: "Inundation",
    phase: 2,
    implemented: true,
    defaultVisible: false,
    isBaseSatellite: false,
    defaultOpacity: 0.85,
    gibsId: "MODIS_Combined_Flood_3-Day",
    tileMatrixSet: "250m",
    format: "png",
    maxZoom: 4,
    minDate: "2021-03-22",
    cadence: "Daily 3-Day Composite (P1D)",
    latencyLabel: "~1 day NRT composite latency",
    refreshIntervalMs: 30 * 60 * 1000,
    source: "NASA GIBS · MODIS Terra + Aqua",
    description: "3-day composite surface water & flood extent anomaly.",
    legend: {
      title: "NRT Flood Water",
      units: "Class",
      type: "categorical",
      items: [
        { label: "Flooded / Anomaly Water", color: "#e5484d" },
        { label: "Reference Surface Water", color: "#3b82f6" },
      ],
    },
  },
  {
    id: "country_borders",
    name: "Country Boundaries",
    category: "Base Vector",
    phase: 1,
    implemented: true,
    defaultVisible: true,
    isVector: true,
    source: "Natural Earth / world-atlas 110m",
    description: "177 sovereign boundaries rendered as 3D vector lines.",
  },
  {
    id: "river_stations",
    name: "River Monitoring Stations",
    category: "Hydrology",
    phase: 1,
    implemented: true,
    defaultVisible: true,
    isVector: true,
    source: "DelugeCorp Historical Network (6 Stations)",
    description: "Active V2 LSTM + Random Forest river station markers.",
  },
  {
    id: "graticule",
    name: "Coordinate Graticule (15°)",
    category: "Reference",
    phase: 1,
    implemented: true,
    defaultVisible: true,
    isVector: true,
    source: "WGS84 Spherical Grid",
    description: "15° latitude and longitude grid lines for spatial inspection.",
  },
];

export const SATELLITE_LAYERS = GLOBE_LAYERS.filter((l) => l.phase === 2 && l.implemented);

export function createInitialLayerState() {
  const state = {};
  for (const layer of GLOBE_LAYERS) {
    state[layer.id] = Boolean(layer.implemented && layer.defaultVisible);
  }
  return state;
}

export function createInitialOpacityState() {
  const state = {};
  for (const layer of SATELLITE_LAYERS) {
    state[layer.id] = layer.defaultOpacity ?? 0.85;
  }
  return state;
}

const providerRegistry = new Map();

export function registerLayerProvider(layerId, provider) {
  providerRegistry.set(layerId, provider);
}

export function getLayerProvider(layerId) {
  return providerRegistry.get(layerId) || null;
}
