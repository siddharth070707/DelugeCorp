/**
 * Modular layer registry for DelugeCorp V4 Global Intelligence.
 * Phase 1 activates vector boundaries, river monitoring stations, and graticules.
 * Phase 2+ satellite and environmental data layers register through this contract without fabricating data.
 */
export const GLOBE_LAYERS = [
  {
    id: "country_borders",
    name: "Country Boundaries",
    category: "Base Vector",
    phase: 1,
    implemented: true,
    defaultVisible: true,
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
    source: "WGS84 Spherical Grid",
    description: "15° latitude and longitude grid lines for spatial inspection.",
  },
  {
    id: "nasa_gibs_imagery",
    name: "NASA GIBS Satellite Imagery",
    category: "Satellite Earth Observation",
    phase: 2,
    implemented: false,
    defaultVisible: false,
    source: "Planned · NASA EOSDIS GIBS WMTS",
    description: "MODIS / VIIRS true-color orbital imagery layer.",
  },
  {
    id: "gpm_rainfall",
    name: "Global Precipitation (GPM IMERG)",
    category: "Atmosphere",
    phase: 2,
    implemented: false,
    defaultVisible: false,
    source: "Planned · NASA GPM / Open-Meteo",
    description: "Multi-satellite rainfall accumulation overlay.",
  },
  {
    id: "cloud_cover",
    name: "Orbital Cloud Fraction",
    category: "Atmosphere",
    phase: 2,
    implemented: false,
    defaultVisible: false,
    source: "Planned · MODIS / GOES Cloud Mask",
    description: "Cloud cover transparency overlay.",
  },
  {
    id: "smap_soil_moisture",
    name: "Soil Moisture (SMAP)",
    category: "Land Surface",
    phase: 2,
    implemented: false,
    defaultVisible: false,
    source: "Planned · NASA SMAP L3/L4",
    description: "Root-zone saturation indicator for runoff sensitivity.",
  },
  {
    id: "flood_extent",
    name: "Satellite Flood Extent",
    category: "Inundation",
    phase: 2,
    implemented: false,
    defaultVisible: false,
    source: "Planned · SAR / MODIS NRT Flood",
    description: "Observed surface inundation polygons.",
  },
];

export function createInitialLayerState() {
  const state = {};
  for (const layer of GLOBE_LAYERS) {
    state[layer.id] = Boolean(layer.implemented && layer.defaultVisible);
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
