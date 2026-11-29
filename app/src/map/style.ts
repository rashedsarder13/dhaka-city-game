/**
 * Game map style: warm sand land, bright water, roads like a board game.
 * No text layers on the canvas: MapLibre cannot shape Bengali conjuncts, so every
 * label is HTML (see DESIGN.md).
 */
import type { StyleSpecification } from 'maplibre-gl';

export const C = {
  land: '#f1e3c6', water: '#4fb3d9', waterLine: '#3a9cc4',
  park: '#a9d27f', grass: '#c5df9c', wood: '#8cc46c', pitch: '#bfe08f', farm: '#e3dba6', cemetery: '#bcd2a6', wetland: '#b6ddd0', sand: '#ecd9a4', airport: '#e2d6c0', industrial: '#e7d2bf',
  arterial: '#ff9f43', arterialCase: '#b8621d', main: '#ffd56b', mainCase: '#b98f2e', street: '#ffffff', streetCase: '#c8b08f', goli: '#fff4e0', goliCase: '#d6bd99',
  ward: '#8a5a3b', city: '#5c2e17', metro: '#d6127e', rail: '#7d6f63',
  fog: '#2b1d33', route: '#5b3df5', discovered: '#11b5a4',
};

const w = (pairs: [number, number][]) => ['interpolate', ['exponential', 1.6], ['zoom'], ...pairs.flat()] as any;

export function buildStyle(): StyleSpecification {
  const roadLayer = (cls: string, color: string, caseColor: string, widths: [number, number][], minzoom: number) => [
    { id: `road-${cls}-case`, type: 'line', source: 'goli', 'source-layer': 'roads', minzoom, filter: ['==', ['get', 'cls'], cls],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['case', ['==', ['get', 'bridge'], 1], '#6b4a2f', caseColor], 'line-width': w(widths.map(([z, v]) => [z, v + 2])) } },
    { id: `road-${cls}`, type: 'line', source: 'goli', 'source-layer': 'roads', minzoom, filter: ['==', ['get', 'cls'], cls],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': color, 'line-width': w(widths) } },
  ];
  return {
    version: 8,
    sources: {
      goli: { type: 'vector', tiles: ['goli://{z}/{x}/{y}'], minzoom: 10, maxzoom: 15, bounds: [90.25, 23.6, 90.6, 23.98] },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': C.land } },
      { id: 'landuse', type: 'fill', source: 'goli', 'source-layer': 'landuse',
        paint: { 'fill-color': ['match', ['get', 'kind'], 'park', C.park, 'grass', C.grass, 'wood', C.wood, 'pitch', C.pitch, 'farm', C.farm, 'cemetery', C.cemetery, 'wetland', C.wetland, 'sand', C.sand, 'airport', C.airport, 'industrial', C.industrial, C.grass] } },
      { id: 'water-area', type: 'fill', source: 'goli', 'source-layer': 'water', filter: ['==', ['get', 'area'], 1], paint: { 'fill-color': C.water } },
      { id: 'water-line', type: 'line', source: 'goli', 'source-layer': 'water', filter: ['==', ['get', 'area'], 0],
        paint: { 'line-color': C.waterLine, 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'],
          10, ['match', ['get', 'kind'], 'river', 1.5, 'canal', 0.4, 0.2],
          16, ['match', ['get', 'kind'], 'river', 10, 'canal', 5, 2]] } },
      { id: 'rail', type: 'line', source: 'goli', 'source-layer': 'rail', filter: ['==', ['get', 'kind'], 'rail'],
        paint: { 'line-color': C.rail, 'line-width': w([[11, 1], [16, 3]]), 'line-dasharray': [3, 2] } },
      ...roadLayer('goli', C.goli, C.goliCase, [[13, 0.6], [15, 2], [18, 9]], 13),
      ...roadLayer('street', C.street, C.streetCase, [[12, 0.6], [15, 3], [18, 14]], 12),
      ...roadLayer('main', C.main, C.mainCase, [[10, 0.8], [15, 5], [18, 20]], 10),
      ...roadLayer('arterial', C.arterial, C.arterialCase, [[10, 1.4], [15, 7], [18, 26]], 10),
      { id: 'metro-line', type: 'line', source: 'goli', 'source-layer': 'rail', filter: ['==', ['get', 'kind'], 'metro'],
        paint: { 'line-color': C.metro, 'line-width': w([[10, 1.5], [16, 5]]), 'line-opacity': 0.9 } },
      { id: 'ward-line', type: 'line', source: 'goli', 'source-layer': 'wards', filter: ['==', ['get', 'kind'], 'ward'], minzoom: 11,
        paint: { 'line-color': C.ward, 'line-width': w([[11, 0.6], [16, 2]]), 'line-dasharray': [2, 2], 'line-opacity': 0.55 } },
      { id: 'city-line', type: 'line', source: 'goli', 'source-layer': 'wards', filter: ['==', ['get', 'kind'], 'city'],
        paint: { 'line-color': C.city, 'line-width': w([[10, 1.5], [16, 4]]), 'line-opacity': 0.8 } },
    ] as any,
  };
}
