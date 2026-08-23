import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import maplibregl, { type GeoJSONSource, type Map as MapLibreMap, type Marker } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { getParcelData, getSoldListings, getGetListingDetailsQueryKey, getGetListingFilterOptionsQueryKey, getGetMapDataQueryKey, getGetParcelDetailsQueryKey, useGetListingDetails, useGetListingFilterOptions, useGetMapData, useGetParcelDetails } from '@workspace/api-client-react';
import {
  Activity,
  AlertTriangle,
  Building2,
  Check,
  ChevronLeft,
  ChevronRight,
  Database,
  MapPin,
  Search,
  SlidersHorizontal,
  Sparkles,
  RotateCcw,
  X,
} from 'lucide-react';

type AnyRecord = Record<string, unknown>;
type Point = { lng: number; lat: number };
type Viewport = { lat: number; lng: number; west: number; south: number; east: number; north: number; zoom: number };
type DataCoverage = Pick<Viewport, 'west' | 'south' | 'east' | 'north'> & { parcelsEnabled: boolean; clusteringEnabled: boolean };
type PolygonGeometry = { type: 'Polygon'; coordinates: number[][][] };
type MultiPolygonGeometry = { type: 'MultiPolygon'; coordinates: number[][][][] };
type ParcelGeometry = PolygonGeometry | MultiPolygonGeometry;
type ParcelFeature = { type: 'Feature'; geometry: ParcelGeometry; properties: AnyRecord };
type FeatureCollection = { type: 'FeatureCollection'; features: ParcelFeature[] };
type Listing = {
  id: string;
  boardId: string;
  point: Point;
  price: string;
  filterPrice: number | null;
  status: string;
  lastStatus: string;
  address: string;
  beds: string;
  baths: string;
  sqft: string;
  style: string;
  raw: AnyRecord;
};
type ListingFilters = {
  style: string;
  minBedrooms: number;
  minBaths: number;
  minPrice: number;
  maxPrice: number;
};
type SearchLocation = {
  locationId: string;
  name: string;
  type?: string;
  subType?: string | null;
  classification?: string | null;
  size?: number | null;
  address?: { streetAddress?: string; city?: string; state?: string; zip?: string; area?: string } | null;
  map?: { latitude: string; longitude: string; geometryType?: string; boundary?: unknown } | null;
  publicRecord?: AnyRecord | null;
};

type Parcel = {
  id: string;
  sourcePoint: Point;
  feature: ParcelFeature;
  address: string;
  acreage: string;
  owner: string;
  landUse: string;
  raw: AnyRecord;
};
type Cluster = {
  count: number;
  lat: number;
  lng: number;
  bounds: { north: number; south: number; east: number; west: number };
};

const sameViewport = (left: Viewport, right: Viewport) =>
  Math.abs(left.lat - right.lat) < 0.000001 &&
  Math.abs(left.lng - right.lng) < 0.000001 &&
  Math.abs(left.west - right.west) < 0.000001 &&
  Math.abs(left.south - right.south) < 0.000001 &&
  Math.abs(left.east - right.east) < 0.000001 &&
  Math.abs(left.north - right.north) < 0.000001 &&
  Math.abs(left.zoom - right.zoom) < 0.0001;

const AUSTIN: Point = { lng: -97.7431, lat: 30.2672 };
const DEFAULT_VIEWPORT: Viewport = { ...AUSTIN, west: -98.1, south: 29.95, east: -97.35, north: 30.55, zoom: 10.6 };
const CLUSTER_ZOOM_THRESHOLD = 15;
const PARCEL_ZOOM_THRESHOLD = 17;
const PARCEL_PAGE_BATCH_SIZE = 4;
const PARCEL_RESULTS_PER_PAGE = 300;
const PARCEL_PAGE_TIMEOUT_MS = 5_000;
const PRICE_SLIDER_MAX = 20_000_000;
const PRICE_SLIDER_STEP = 50_000;
const DEFAULT_LISTING_FILTERS: ListingFilters = {
  style: '',
  minBedrooms: 0,
  minBaths: 0,
  minPrice: 0,
  maxPrice: PRICE_SLIDER_MAX,
};
// Re-fetch parcels when the map centre moves more than this many degrees (~200 m)
// so a smaller pan cannot expose an unrequested edge of the parcel fabric.
const PARCEL_REFETCH_RADIUS_DEG = 0.002;

const read = (source: AnyRecord | undefined, paths: string[], fallback = ''): string => {
  for (const path of paths) {
    const value = path.split('.').reduce<unknown>((acc, key) => (acc && typeof acc === 'object' ? (acc as AnyRecord)[key] : undefined), source);
    if (value !== undefined && value !== null && String(value).trim() !== '') return String(value);
  }
  return fallback;
};

const formatCurrency = (raw: string): string => {
  const n = parseFloat(String(raw).replace(/[^0-9.-]/g, ''));
  if (isNaN(n)) return raw;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
};

const listingAddressFrom = (source: AnyRecord | undefined): string => {
  const street = [
    read(source, ['address.streetNumber']),
    read(source, ['address.unitNumber']) ? `#${read(source, ['address.unitNumber'])}` : '',
    read(source, ['address.streetName', 'address.street']),
    read(source, ['address.streetSuffix']),
  ].filter(Boolean).join(' ');
  const locality = [
    read(source, ['address.city']),
    read(source, ['address.state']),
    read(source, ['address.zip']),
  ].filter(Boolean).join(' ');
  return [street, locality].filter(Boolean).join(', ') || read(source, ['address.full', 'address.address', 'fullAddress'], 'Unlisted address');
};

const detailCount = (source: AnyRecord, primary: string[], plus: string[], fallback = '—') => {
  const value = read(source, primary);
  const extra = read(source, plus);
  if (!value) return fallback;
  return extra ? `${value} + ${extra}` : value;
};

const photoUrl = (path: string) => path.startsWith('http') ? path : `https://cdn.repliers.io/${path}`;
const hasListing = (listing: Listing | null) => Boolean(listing);
const compactListingPrice = (price: string) => {
  const amount = Number(price.replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(amount)) return price;
  if (amount >= 1_000_000) {
    const millions = amount / 1_000_000;
    return `$${millions.toFixed(millions >= 10 ? 0 : 1).replace(/\.0$/, '')}M`;
  }
  if (amount >= 1_000) return `$${Math.round(amount / 1_000)}K`;
  return price;
};
const listingPriceLabel = (listing: Listing) => listing.price === 'Price unavailable' ? 'MLS' : compactListingPrice(listing.price);
const listingPriceValue = (listing: Listing) => listing.filterPrice;
const formatFilterPrice = (amount: number) => {
  if (amount === 0) return 'Any';
  if (amount >= 1_000_000) return `$${(amount / 1_000_000).toFixed(amount % 1_000_000 === 0 ? 0 : 1)}M`;
  return `$${Math.round(amount / 1_000)}K`;
};
const listingMatchesFilters = (listing: Listing, filters: ListingFilters) => {
  if (filters.style && listing.style.localeCompare(filters.style, undefined, { sensitivity: 'accent' }) !== 0) return false;
  if (filters.minBedrooms > 0 && (Number.parseFloat(listing.beds) || 0) < filters.minBedrooms) return false;
  if (filters.minBaths > 0 && (Number.parseFloat(listing.baths) || 0) < filters.minBaths) return false;
  if (filters.minPrice > 0 || (filters.maxPrice > 0 && filters.maxPrice < PRICE_SLIDER_MAX)) {
    const price = listingPriceValue(listing);
    const maximum = filters.maxPrice > 0 ? filters.maxPrice : PRICE_SLIDER_MAX;
    if (price === null || price < filters.minPrice || price > maximum) return false;
  }
  return true;
};
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[character] ?? character));

const listingPriceIcon = (listing: Listing, sold = false) => L.divIcon({
  className: 'listing-price-icon',
  html: `<button type="button" class="listing-price-pill listing-price-pill-leaflet ${sold ? 'listing-price-pill-sold' : 'listing-price-pill-active'}" aria-label="Select ${escapeHtml(listing.address)}">${escapeHtml(listingPriceLabel(listing))}</button>`,
  iconSize: [0, 0],
  iconAnchor: [0, 0],
});

const viewportContains = (
  coverage: Pick<Viewport, 'west' | 'south' | 'east' | 'north'>,
  viewport: Pick<Viewport, 'west' | 'south' | 'east' | 'north'>,
) =>
  viewport.west >= coverage.west &&
  viewport.south >= coverage.south &&
  viewport.east <= coverage.east &&
  viewport.north <= coverage.north;

const expandViewport = (viewport: Viewport, padding = 0.35): Viewport => {
  const longitudePadding = (viewport.east - viewport.west) * padding;
  const latitudePadding = (viewport.north - viewport.south) * padding;
  return {
    ...viewport,
    west: viewport.west - longitudePadding,
    south: viewport.south - latitudePadding,
    east: viewport.east + longitudePadding,
    north: viewport.north + latitudePadding,
  };
};

const viewportMapParam = (viewport: Viewport) =>
  JSON.stringify([[
    [viewport.west, viewport.north],
    [viewport.east, viewport.north],
    [viewport.east, viewport.south],
    [viewport.west, viewport.south],
  ]]);

const pointInViewport = (point: Point, viewport: Viewport) =>
  point.lng >= viewport.west &&
  point.lng <= viewport.east &&
  point.lat >= viewport.south &&
  point.lat <= viewport.north;

const geometryBounds = (geometry: ParcelGeometry) => {
  const coordinates: number[][] = [];
  const collect = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    if (value.length >= 2 && typeof value[0] === 'number' && typeof value[1] === 'number') {
      coordinates.push(value as number[]);
      return;
    }
    value.forEach(collect);
  };
  collect(geometry.coordinates);
  if (coordinates.length === 0) return null;
  const longitudes = coordinates.map(([lng]) => lng);
  const latitudes = coordinates.map(([, lat]) => lat);
  return {
    west: Math.min(...longitudes),
    south: Math.min(...latitudes),
    east: Math.max(...longitudes),
    north: Math.max(...latitudes),
  };
};

const parcelIntersectsViewport = (parcel: Parcel, viewport: Viewport) => {
  const bounds = geometryBounds(parcel.feature.geometry);
  return Boolean(
    bounds &&
    bounds.east >= viewport.west &&
    bounds.west <= viewport.east &&
    bounds.north >= viewport.south &&
    bounds.south <= viewport.north,
  );
};

const numberFrom = (source: AnyRecord, paths: string[]): number | undefined => {
  const value = Number(read(source, paths));
  return Number.isFinite(value) ? value : undefined;
};

const pointFrom = (source: AnyRecord): Point | null => {
  const lng = numberFrom(source, ['longitude', 'lng', 'lon', 'map.longitude', 'coordinates.0', 'geo.coordinates.0', 'location.longitude', 'location.geo.coordinates.0', 'address.longitude']);
  const lat = numberFrom(source, ['latitude', 'lat', 'map.latitude', 'coordinates.1', 'geo.coordinates.1', 'location.latitude', 'location.geo.coordinates.1', 'address.latitude']);
  return lng !== undefined && lat !== undefined && Math.abs(lng) <= 180 && Math.abs(lat) <= 90 ? { lng, lat } : null;
};

const geometryFrom = (source: AnyRecord): ParcelGeometry | null => {
  const map = source.map as AnyRecord | undefined;
  if (map && Array.isArray(map.boundary)) {
    const geometryType = map.geometryType === 'Polygon' ? 'Polygon' : 'MultiPolygon';
    return { type: geometryType, coordinates: map.boundary } as ParcelGeometry;
  }
  const candidates = ['geometry', 'geojson', 'geoJson', 'polygon', 'location.geometry', 'location.geojson', 'location.geoJson', 'location.polygon'];
  for (const path of candidates) {
    const value = path.split('.').reduce<unknown>((acc, key) => (acc && typeof acc === 'object' ? (acc as AnyRecord)[key] : undefined), source);
    if (value && typeof value === 'object') {
      const candidate = value as AnyRecord;
      if (candidate.type === 'Feature' && candidate.geometry && typeof candidate.geometry === 'object') return candidate.geometry as ParcelGeometry;
      if (candidate.type === 'Polygon' || candidate.type === 'MultiPolygon') return candidate as unknown as ParcelGeometry;
      if (Array.isArray(value)) {
        const first = value[0];
        if (Array.isArray(first) && Array.isArray(first[0])) return { type: 'Polygon', coordinates: value as number[][][] } as PolygonGeometry;
      }
    }
  }
  return null;
};

const normalizeListings = (items: unknown[], options: { preferSoldPrice?: boolean } = {}): Listing[] => items.flatMap((item, index) => {
  const raw = (item && typeof item === 'object' ? item : {}) as AnyRecord;
  const point = pointFrom(raw) ?? pointFrom((raw.property as AnyRecord) ?? {}) ?? pointFrom((raw.address as AnyRecord) ?? {});
  if (!point) return [];
  const listPrice = numberFrom(raw, ['listPrice', 'list_price', 'price', 'listing.listPrice', 'property.listPrice']);
  const soldPrice = numberFrom(raw, ['soldPrice', 'sold_price', 'listing.soldPrice', 'property.soldPrice']);
  const filterPrice = (options.preferSoldPrice ? (soldPrice ?? listPrice) : listPrice) ?? null;
  const address = listingAddressFrom(raw);
  return [{
    id: read(raw, ['mlsNumber', 'mlsId', 'listingId', 'id', 'property.id'], `listing-${index}`),
    boardId: read(raw, ['boardId', 'board.id']),
    point,
    price: listPrice ? `$${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(listPrice)}` : 'Price unavailable',
    filterPrice,
    status: read(raw, ['standardStatus', 'status', 'listing.status'], 'Active'),
    lastStatus: read(raw, ['lastStatus', 'listing.lastStatus']),
    address,
    beds: detailCount(raw, ['details.numBedrooms', 'bedrooms', 'beds', 'property.bedrooms'], ['details.numBedroomsPlus']),
    baths: detailCount(raw, ['details.numBathrooms', 'bathrooms', 'baths', 'property.bathrooms'], ['details.numBathroomsPlus']),
    sqft: read(raw, ['details.sqft', 'sqft', 'livingArea', 'buildingArea', 'property.sqft'], '—'),
    style: read(raw, ['details.style', 'style', 'property.style']),
    raw,
  }];
});

const normalizeParcels = (items: unknown[], sourcePoint: Point): Parcel[] => items.flatMap((item, index) => {
  const raw = (item && typeof item === 'object' ? item : {}) as AnyRecord;
  const geometry = geometryFrom(raw);
  if (!geometry || (geometry.type !== 'Polygon' && geometry.type !== 'MultiPolygon')) return [];
  const feature = { type: 'Feature', geometry, properties: {} } as ParcelFeature;
  return [{
    id: read(raw, ['locationId', 'id', 'parcelId', 'apn', 'parcelNumber', 'taxId'], `parcel-${index}`),
    sourcePoint,
    feature,
    address: read(raw, ['address.full', 'address.streetAddress', 'address.address', 'siteAddress', 'location.address', 'name'], 'Address not recorded'),
    acreage: read(raw, ['acreage', 'acres', 'lotSize', 'size', 'publicRecord.lotSizeAcres'], '—'),
    owner: read(raw, ['owner', 'ownerName', 'owner.name', 'publicRecord.ownerFullName'], 'Owner withheld'),
    landUse: read(raw, ['landUse', 'useCode', 'classification', 'subType', 'propertyType', 'zoning', 'publicRecord.standardizedLandUse'], 'Land use not recorded'),
    raw,
  }];
});

// Multiple public-record entries can refer to the same physical parcel. Keep
// each record available for lookup, but only send one copy of its exact
// geometry to the map renderer.
const geometryFingerprint = (parcel: Parcel) => JSON.stringify(parcel.feature.geometry);

const ringAreaSqMeters = (ring: number[][]) => {
  if (ring.length < 3) return 0;
  const earthRadiusMeters = 6_378_137;
  let area = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const current = ring[index];
    const next = ring[(index + 1) % ring.length];
    const currentLng = (current[0] * Math.PI) / 180;
    const nextLng = (next[0] * Math.PI) / 180;
    const currentLat = (current[1] * Math.PI) / 180;
    const nextLat = (next[1] * Math.PI) / 180;
    area += (nextLng - currentLng) * (2 + Math.sin(currentLat) + Math.sin(nextLat));
  }
  return Math.abs(area * earthRadiusMeters ** 2 / 2);
};

const geometryAreaSqMeters = (geometry: ParcelGeometry) => {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  return polygons.reduce(
    (total, polygon) => total + Math.max(0, ringAreaSqMeters(polygon[0]) - polygon.slice(1).reduce((holes, hole) => holes + ringAreaSqMeters(hole), 0)),
    0,
  );
};

const parcelAreaSqFeet = (parcel: Parcel) => Math.round(geometryAreaSqMeters(parcel.feature.geometry) * 10.7639104167);

const formatSquareFeet = (squareFeet: number) => `${new Intl.NumberFormat('en-US').format(squareFeet)} SF`;

const pointInRing = (point: Point, ring: number[][]) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect = yi > point.lat !== yj > point.lat && point.lng < ((xj - xi) * (point.lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
};

const parcelContains = (parcel: Parcel, point: Point) => {
  const geometry = parcel.feature.geometry;
  if (geometry.type === 'Polygon') return geometry.coordinates.length > 0 && pointInRing(point, geometry.coordinates[0]);
  return geometry.coordinates.some((polygon: number[][][]) => polygon.length > 0 && pointInRing(point, polygon[0]));
};

const canUseWebGL = () => {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      canvas.getContext('webgl2') ||
      canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl'),
    );
  } catch {
    return false;
  }
};

function ParcelBoundaryMap({ parcel, listing, mapboxToken }: { parcel: Parcel | null; listing?: Listing | null; mapboxToken?: string }) {
  const mapContainer = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!mapContainer.current || !parcel) return;
    const map = L.map(mapContainer.current, {
      zoomControl: false,
      scrollWheelZoom: false,
      dragging: false,
      doubleClickZoom: false,
      touchZoom: false,
      boxZoom: false,
      keyboard: false,
    });
    map.setView([parcel.sourcePoint.lat, parcel.sourcePoint.lng], 16, { animate: false });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 20,
      attribution: '© OpenStreetMap',
    }).addTo(map);
    if (mapboxToken) {
      L.tileLayer(
        `https://api.mapbox.com/styles/v1/mapbox/light-v11/tiles/256/{z}/{x}/{y}@2x?access_token=${encodeURIComponent(mapboxToken)}`,
        { maxZoom: 20, attribution: '© Mapbox' },
      ).addTo(map);
    }
    const boundary = L.geoJSON(parcel.feature as unknown as GeoJSON.GeoJsonObject, {
      style: {
        color: '#a84430',
        weight: 2.5,
        fillColor: '#d95e43',
        fillOpacity: 0.28,
      },
    }).addTo(map);
    if (listing) {
      L.circleMarker([listing.point.lat, listing.point.lng], {
        radius: 5,
        color: '#fff8ed',
        weight: 2,
        fillColor: '#d95e43',
        fillOpacity: 1,
      }).addTo(map);
    }
    const bounds = boundary.getBounds();
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [20, 20], maxZoom: 18, animate: false });
    const invalidateSizeTimer = window.setTimeout(() => {
      if (mapContainer.current && map.getContainer() === mapContainer.current) {
        map.invalidateSize();
      }
    }, 0);
    return () => {
      window.clearTimeout(invalidateSizeTimer);
      map.stop();
      map.remove();
    };
  }, [listing, mapboxToken, parcel]);

  if (!parcel) {
    return <div className="mt-2 flex h-44 items-center justify-center rounded-lg border border-dashed border-[#c9cfc3] bg-[#efebe0] px-5 text-center text-xs leading-5 text-[#718980]">Parcel boundary loading…</div>;
  }

  return <div ref={mapContainer} className="mt-2 h-44 overflow-hidden rounded-lg border border-[#d8d2c3] bg-[#dfe7df]" data-testid="parcel-boundary-map" aria-label="Parcel boundary map" />;
}

function MapSkeleton() {
  return <div className="absolute inset-0 overflow-hidden bg-[#dfe7df]">
    <div className="absolute inset-0 opacity-40" style={{ backgroundImage: 'linear-gradient(28deg, transparent 48%, #b5c5bc 49%, transparent 50%), linear-gradient(117deg, transparent 48%, #c1cdc1 49%, transparent 50%)', backgroundSize: '190px 150px, 240px 190px' }} />
    <div className="absolute left-[18%] top-[28%] h-40 w-64 rounded-full border-[22px] border-[#c2d2c5]/50" />
    <div className="absolute right-[20%] top-[20%] h-56 w-72 rounded-[50%] border-[15px] border-[#c2d2c5]/50" />
    <div className="absolute left-1/3 top-1/2 h-px w-1/2 skeleton-shine" />
    <div className="absolute left-1/4 top-1/3 h-2 w-2 animate-pulse rounded-full bg-[#7ca995]/50" />
    <div className="absolute bottom-10 left-1/2 text-center text-xs tracking-[.16em] text-[#54736a]">CALIBRATING MAP LAYERS</div>
  </div>;
}

function ListingFilterPanel({
  filters,
  styles,
  stylesLoading,
  stylesError,
  onChange,
  onReset,
  onRetryStyles,
}: {
  filters: ListingFilters;
  styles: string[];
  stylesLoading: boolean;
  stylesError: boolean;
  onChange: (change: Partial<ListingFilters>) => void;
  onReset: () => void;
  onRetryStyles: () => void;
}) {
  const hasFilters = filters.style || filters.minBedrooms > 0 || filters.minBaths > 0 || filters.minPrice > 0 || (filters.maxPrice > 0 && filters.maxPrice < PRICE_SLIDER_MAX);

  return <div className="mb-3 w-[min(302px,calc(100vw-32px))] rounded-md border border-[#c9cfc3] bg-[#fffdf7]/98 p-3 shadow-[var(--shadow-md)]">
    <div className="mb-3 flex items-center justify-between gap-3">
      <div>
        <div className="font-display text-sm font-semibold text-[#24434a]">Listing filters</div>
        <div className="mt-0.5 font-mono text-[9px] tracking-[.09em] text-[#789087]">REFINE MLS ACTIVITY</div>
      </div>
      <button type="button" onClick={onReset} disabled={!hasFilters} className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-[9px] text-[#5d7a72] transition hover:bg-[#e9efe8] disabled:cursor-not-allowed disabled:opacity-40" data-testid="button-reset-filters">
        <RotateCcw size={11} />RESET
      </button>
    </div>

    <label className="block">
      <span className="font-mono text-[9px] tracking-[.11em] text-[#789087]">STYLE</span>
      <select value={filters.style} onChange={(event) => onChange({ style: event.target.value })} className="mt-1 h-9 w-full rounded-md border border-[#c9cfc3] bg-[#f7f3e8] px-2 text-xs font-medium text-[#31575a] outline-none transition focus:border-[#5f9a88] focus:ring-2 focus:ring-[#b7d6c9]" aria-label="Property style" data-testid="select-filter-style">
        <option value="">All styles</option>
        {styles.map((style) => <option key={style} value={style}>{style}</option>)}
      </select>
      {stylesLoading && <span className="mt-1 block font-mono text-[9px] text-[#789087]">Loading style options…</span>}
      {stylesError && <span className="mt-1 flex items-center justify-between gap-2 font-mono text-[9px] text-[#a3503b]">Style options unavailable <button type="button" onClick={onRetryStyles} className="font-semibold underline underline-offset-2">Retry</button></span>}
    </label>

    <div className="mt-3 grid grid-cols-2 gap-2">
      <label className="block">
        <span className="font-mono text-[9px] tracking-[.11em] text-[#789087]">MIN BEDS</span>
        <select value={filters.minBedrooms} onChange={(event) => onChange({ minBedrooms: Number(event.target.value) })} className="mt-1 h-9 w-full rounded-md border border-[#c9cfc3] bg-[#f7f3e8] px-2 text-xs font-medium text-[#31575a] outline-none transition focus:border-[#5f9a88] focus:ring-2 focus:ring-[#b7d6c9]" aria-label="Minimum bedrooms" data-testid="select-filter-min-beds">
          <option value={0}>Any</option>
          {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value}+</option>)}
        </select>
      </label>
      <label className="block">
        <span className="font-mono text-[9px] tracking-[.11em] text-[#789087]">MIN BATHS</span>
        <select value={filters.minBaths} onChange={(event) => onChange({ minBaths: Number(event.target.value) })} className="mt-1 h-9 w-full rounded-md border border-[#c9cfc3] bg-[#f7f3e8] px-2 text-xs font-medium text-[#31575a] outline-none transition focus:border-[#5f9a88] focus:ring-2 focus:ring-[#b7d6c9]" aria-label="Minimum bathrooms" data-testid="select-filter-min-baths">
          <option value={0}>Any</option>
          {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value}+</option>)}
        </select>
      </label>
    </div>

    <div className="mt-3 border-t border-[#e3ded2] pt-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[9px] tracking-[.11em] text-[#789087]">PRICE RANGE</span>
        <span className="font-mono text-[10px] font-medium text-[#31575a]">{formatFilterPrice(filters.minPrice)} — {filters.maxPrice === PRICE_SLIDER_MAX ? '$20M+' : formatFilterPrice(filters.maxPrice)}</span>
      </div>
      <label className="mt-2 block">
        <span className="sr-only">Minimum price</span>
        <input type="range" min={0} max={PRICE_SLIDER_MAX} step={PRICE_SLIDER_STEP} value={filters.minPrice} onChange={(event) => onChange({ minPrice: Math.min(Number(event.target.value), filters.maxPrice) })} className="filter-price-slider w-full accent-[#397667]" aria-label="Minimum price" data-testid="slider-filter-min-price" />
      </label>
      <label className="mt-1 block">
        <span className="sr-only">Maximum price</span>
        <input type="range" min={PRICE_SLIDER_STEP} max={PRICE_SLIDER_MAX} step={PRICE_SLIDER_STEP} value={Math.max(filters.maxPrice, PRICE_SLIDER_STEP)} onChange={(event) => onChange({ maxPrice: Math.max(Number(event.target.value), filters.minPrice, PRICE_SLIDER_STEP) })} className="filter-price-slider w-full accent-[#d07053]" aria-label="Maximum price" data-testid="slider-filter-max-price" />
      </label>
      <div className="mt-1 flex justify-between font-mono text-[8px] text-[#8fa098]"><span>$0</span><span>$20M+</span></div>
    </div>
  </div>;
}

export default function MapWorkspace() {
  const mapContainer = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const leafletMapRef = useRef<L.Map | null>(null);
  const leafletLayersRef = useRef<L.LayerGroup | null>(null);
  const markerRefs = useRef<Marker[]>([]);
  const [viewport, setViewport] = useState<Viewport>(DEFAULT_VIEWPORT);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState(false);
  const [renderer, setRenderer] = useState<'maplibre' | 'leaflet'>('leaflet');
  const [selectedListing, setSelectedListing] = useState<Listing | null>(null);
  const [selectedParcel, setSelectedParcel] = useState<Parcel | null>(null);
  const [search, setSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [listingFilters, setListingFilters] = useState<ListingFilters>(DEFAULT_LISTING_FILTERS);
  const [suggestions, setSuggestions] = useState<SearchLocation[]>([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [pendingParcelId, setPendingParcelId] = useState<string | null>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const [requestViewport, setRequestViewport] = useState<Viewport>(() => expandViewport(DEFAULT_VIEWPORT));
  const [cachedListings, setCachedListings] = useState<Listing[]>([]);
  const [cachedSoldListings, setCachedSoldListings] = useState<Listing[]>([]);
  const [cachedParcels, setCachedParcels] = useState<Parcel[]>([]);
  const [parcelLoading, setParcelLoading] = useState(false);
  const [completedParcelCoverage, setCompletedParcelCoverage] = useState<Viewport[]>([]);
  const mapboxToken = import.meta.env.VITE_MAPBOX_ACCESS_TOKEN as string | undefined;
  const parcelsRef = useRef<Parcel[]>([]);
  const coverageRef = useRef<DataCoverage[]>([]);
  const lastFetchedAtRef = useRef<string | null>(null);
  const [parcelViewport, setParcelViewport] = useState<Viewport | null>(null);
  const lastParcelCenterRef = useRef<Point | null>(null);
  const lastParcelViewportRef = useRef<Viewport | null>(null);
  const lastParcelObservedZoomRef = useRef<number | null>(null);
  // Cluster-mode viewport tracking — coverage caching doesn't apply to clusters
  const prevClusteringRef = useRef<boolean>(DEFAULT_VIEWPORT.zoom < CLUSTER_ZOOM_THRESHOLD);
  const lastClusterViewportRef = useRef<Viewport | null>(null);
  // Tracks which parcel IDs have already been rendered — new IDs get the fade-in class
  const renderedParcelIdsRef = useRef<Set<string>>(new Set());

  const params = useMemo(() => ({
    lat: requestViewport.lat,
    long: requestViewport.lng,
    west: requestViewport.west,
    south: requestViewport.south,
    east: requestViewport.east,
    north: requestViewport.north,
    zoom: requestViewport.zoom,
    ...(listingFilters.style ? { style: listingFilters.style } : {}),
    ...(listingFilters.minBedrooms > 0 ? { minBedrooms: listingFilters.minBedrooms } : {}),
    ...(listingFilters.minBaths > 0 ? { minBaths: listingFilters.minBaths } : {}),
    ...(listingFilters.minPrice > 0 ? { minPrice: listingFilters.minPrice } : {}),
    ...(listingFilters.maxPrice > 0 && listingFilters.maxPrice < PRICE_SLIDER_MAX ? { maxPrice: listingFilters.maxPrice } : {}),
  }), [requestViewport, listingFilters]);

  const mapQuery = useGetMapData(params, {
    query: {
      queryKey: getGetMapDataQueryKey(params),
      placeholderData: (previous) => previous,
      staleTime: 12_000,
      refetchOnWindowFocus: false,
    },
  });
  const filterOptionsQuery = useGetListingFilterOptions({
    query: {
      queryKey: getGetListingFilterOptionsQueryKey(),
      staleTime: 5 * 60_000,
      refetchOnWindowFocus: false,
    },
  });

  const updateViewport = useCallback((nextViewport: Viewport) => {
    setViewport((current) => sameViewport(current, nextViewport) ? current : nextViewport);
    const needsParcels = nextViewport.zoom >= PARCEL_ZOOM_THRESHOLD;
    const nextClustering = nextViewport.zoom < CLUSTER_ZOOM_THRESHOLD;
    const modeFlipped = prevClusteringRef.current !== nextClustering;
    prevClusteringRef.current = nextClustering;

    let shouldFetch = false;
    if (nextClustering) {
      // Cluster mode: never use coverage — clusterPrecision changes with zoom so
      // every significant viewport shift produces a different cluster layout.
      // Refetch when mode just flipped or the centre / zoom moved enough to matter.
      const last = lastClusterViewportRef.current;
      shouldFetch =
        modeFlipped ||
        !last ||
        Math.abs(nextViewport.lat - last.lat) > 0.04 ||
        Math.abs(nextViewport.lng - last.lng) > 0.04 ||
        Math.abs(nextViewport.zoom - last.zoom) > 0.5;
      if (shouldFetch) lastClusterViewportRef.current = nextViewport;
    } else {
      // Listing mode: use coverage so panning doesn't re-fetch already-seen areas.
      const covered = coverageRef.current.some(
        (coverage) =>
          viewportContains(coverage, nextViewport) &&
          (!needsParcels || coverage.parcelsEnabled) &&
          !coverage.clusteringEnabled,
      );
      shouldFetch = !covered;
    }

    if (shouldFetch) setRequestViewport(expandViewport(nextViewport));

    // Parcel trigger: re-fetch whenever the centre moves more than PARCEL_REFETCH_RADIUS_DEG
    if (nextViewport.zoom >= PARCEL_ZOOM_THRESHOLD) {
      const last = lastParcelCenterRef.current;
      const lastViewport = lastParcelViewportRef.current;
      const centre = { lat: nextViewport.lat, lng: nextViewport.lng };
      const zoomChanged = lastParcelObservedZoomRef.current !== null && nextViewport.zoom !== lastParcelObservedZoomRef.current;
      lastParcelObservedZoomRef.current = nextViewport.zoom;
      if (
        !last ||
        !lastViewport ||
        zoomChanged ||
        !viewportContains(lastViewport, nextViewport) ||
        Math.abs(centre.lat - last.lat) > PARCEL_REFETCH_RADIUS_DEG ||
        Math.abs(centre.lng - last.lng) > PARCEL_REFETCH_RADIUS_DEG
      ) {
        lastParcelCenterRef.current = centre;
        lastParcelViewportRef.current = nextViewport;
        setParcelViewport((current) => current && sameViewport(current, nextViewport) ? current : nextViewport);
      }
    } else {
      lastParcelCenterRef.current = null;
      lastParcelViewportRef.current = null;
      lastParcelObservedZoomRef.current = null;
      setParcelViewport((current) => current === null ? current : null);
    }
  }, []);

  useEffect(() => {
    const fetchedAt = mapQuery.data?.fetchedAt;
    if (!mapQuery.data || !fetchedAt || fetchedAt === lastFetchedAtRef.current) return;
    lastFetchedAtRef.current = fetchedAt;

    const incomingListings = normalizeListings(mapQuery.data.listings ?? []);
    setCachedListings((current) => {
      const merged = new Map(current.map((listing) => [listing.id, listing]));
      incomingListings.forEach((listing) => merged.set(listing.id, listing));
      return Array.from(merged.values());
    });
    coverageRef.current = [
      ...coverageRef.current,
      {
        west: requestViewport.west,
        south: requestViewport.south,
        east: requestViewport.east,
        north: requestViewport.north,
        parcelsEnabled: Boolean(mapQuery.data.parcelsEnabled),
        clusteringEnabled: Boolean(mapQuery.data.clusteringEnabled),
      },
    ];
  }, [mapQuery.data, requestViewport]);

  useEffect(() => {
    if (!parcelViewport || parcelViewport.zoom < PARCEL_ZOOM_THRESHOLD) {
      setParcelLoading(false);
      return;
    }

    const controller = new AbortController();
    const sourcePoint = { lat: parcelViewport.lat, lng: parcelViewport.lng };
    setParcelLoading(true);

    const loadPages = async () => {
      try {
        const fetchPage = async (pageNum: number) => {
          const pageController = new AbortController();
          const cancelPage = () => pageController.abort();
          const timeout = window.setTimeout(cancelPage, PARCEL_PAGE_TIMEOUT_MS);
          controller.signal.addEventListener('abort', cancelPage, { once: true });
          try {
            return await getParcelData(
              { lat: sourcePoint.lat, long: sourcePoint.lng, map: viewportMapParam(parcelViewport), pageNum },
              { signal: pageController.signal },
            );
          } finally {
            window.clearTimeout(timeout);
            controller.signal.removeEventListener('abort', cancelPage);
          }
        }

        const mergedParcels = new Map<string, Parcel>();
        let nextPageNum = 1;
        let reachedEnd = false;
        // Repliers sorts parcel pages spatially, so a dense viewport can require
        // more than ten pages. Fetch small concurrent batches until it returns a
        // short or empty page, then commit the complete merged result once.
        while (!reachedEnd && !controller.signal.aborted) {
          const pages = await Promise.all(
            Array.from({ length: PARCEL_PAGE_BATCH_SIZE }, (_, index) => fetchPage(nextPageNum + index)),
          );
          nextPageNum += PARCEL_PAGE_BATCH_SIZE;
          for (const page of pages) {
            if (controller.signal.aborted) return;
            const uniqueCountBeforePage = mergedParcels.size;
            normalizeParcels(page.parcels, sourcePoint).forEach((parcel) => mergedParcels.set(parcel.id, parcel));
            if (
              page.parcels.length === 0 ||
              page.parcels.length < PARCEL_RESULTS_PER_PAGE ||
              mergedParcels.size === uniqueCountBeforePage
            ) {
              reachedEnd = true;
              break;
            }
          }
        }

        if (controller.signal.aborted) return;
        setCachedParcels((current) => {
          const merged = new Map(current.map((parcel) => [parcel.id, parcel]));
          mergedParcels.forEach((parcel) => merged.set(parcel.id, parcel));
          return Array.from(merged.values());
        });
        setCompletedParcelCoverage((current) => [...current, parcelViewport].slice(-24));
      } catch (error) {
        if (!controller.signal.aborted) {
          setParcelLoading(false);
        }
      } finally {
        if (!controller.signal.aborted) setParcelLoading(false);
      }
    };

    void loadPages();
    return () => {
      controller.abort();
    };
  }, [parcelViewport]);

  // Sold listings: progressively fetch when in listing mode. Same viewport trigger as
  // active listings so the two layers stay in sync without a separate state machine.
  const SOLD_PAGE_LIMIT = 5;
  useEffect(() => {
    if (requestViewport.zoom < CLUSTER_ZOOM_THRESHOLD) return;
    const controller = new AbortController();
    const { west, south, east, north } = requestViewport;

    const loadPages = async () => {
      for (let pageNum = 1; pageNum <= SOLD_PAGE_LIMIT; pageNum++) {
        if (controller.signal.aborted) return;
        try {
          const page = await getSoldListings(
            { west, south, east, north, pageNum },
            { signal: controller.signal },
          );
          const incoming = normalizeListings(page.listings ?? [], { preferSoldPrice: true });
          if (incoming.length === 0) break;
          setCachedSoldListings((current) => {
            const merged = new Map(current.map((l) => [l.id, l]));
            incoming.forEach((l) => merged.set(l.id, l));
            return Array.from(merged.values());
          });
          if ((page.listings ?? []).length < 200) break;
        } catch {
          break;
        }
      }
    };

    void loadPages();
    return () => controller.abort();
  }, [requestViewport]);

  const clusteringEnabled = viewport.zoom < (mapQuery.data?.clusterZoomThreshold ?? CLUSTER_ZOOM_THRESHOLD);
  const clusters = useMemo<Cluster[]>(() => {
    if (!clusteringEnabled) return [];
    const raw = (mapQuery.data as Record<string, unknown> | undefined)?.clusters;
    if (!Array.isArray(raw)) return [];
    return raw as Cluster[];
  }, [clusteringEnabled, mapQuery.data]);

  const listings = useMemo(
    () => clusteringEnabled ? [] : cachedListings.filter((listing) => pointInViewport(listing.point, viewport) && listingMatchesFilters(listing, listingFilters)),
    [cachedListings, clusteringEnabled, listingFilters, viewport],
  );
  const soldListings = useMemo(
    () => clusteringEnabled ? [] : cachedSoldListings.filter((listing) => pointInViewport(listing.point, viewport) && listingMatchesFilters(listing, listingFilters)),
    [cachedSoldListings, clusteringEnabled, listingFilters, viewport],
  );
  const parcels = useMemo(
    () => cachedParcels.filter((parcel) => parcelIntersectsViewport(parcel, viewport)),
    [cachedParcels, viewport],
  );
  const mapParcels = useMemo(() => {
    const unique = new Map<string, Parcel>();
    parcels.forEach((parcel) => {
      const fingerprint = geometryFingerprint(parcel);
      const existing = unique.get(fingerprint);
      // Prefer the focused record as the rendered representative so its
      // boundary retains the selected treatment.
      if (!existing || parcel.id === selectedParcel?.id) unique.set(fingerprint, parcel);
    });
    return Array.from(unique.values());
  }, [parcels, selectedParcel?.id]);
  parcelsRef.current = parcels;
  const parcelsVisible =
    viewport.zoom >= (mapQuery.data?.parcelZoomThreshold ?? PARCEL_ZOOM_THRESHOLD) &&
    completedParcelCoverage.some((coverage) => viewportContains(coverage, viewport));
  const occupiedParcelIds = useMemo(() => new Set(parcels.filter((parcel) => listings.some((listing) => parcelContains(parcel, listing.point))).map((parcel) => parcel.id)), [listings, parcels]);
  // Parcels that contain a sold listing but no active listing
  const soldOccupiedParcelIds = useMemo(() => new Set(
    parcels
      .filter((parcel) => !occupiedParcelIds.has(parcel.id) && soldListings.some((l) => parcelContains(parcel, l.point)))
      .map((parcel) => parcel.id),
  ), [soldListings, parcels, occupiedParcelIds]);
  const selectedListingParcel = useMemo(
    () => selectedListing ? parcels.find((parcel) => parcelContains(parcel, selectedListing.point)) ?? null : null,
    [parcels, selectedListing],
  );
  const listingDetailsQuery = useGetListingDetails(
    {
      mlsNumber: selectedListing?.id ?? '',
      boardId: selectedListing?.boardId ?? '',
      lat: selectedListing?.point.lat,
      long: selectedListing?.point.lng,
    },
    {
      query: {
        queryKey: getGetListingDetailsQueryKey({
          mlsNumber: selectedListing?.id ?? '',
          boardId: selectedListing?.boardId ?? '',
          lat: selectedListing?.point.lat,
          long: selectedListing?.point.lng,
        }),
        enabled: Boolean(selectedListing?.id && selectedListing.boardId),
        staleTime: 60_000,
        refetchOnWindowFocus: false,
      },
    },
  );
  const parcelDetailsQuery = useGetParcelDetails(
    {
      lat: selectedParcel?.sourcePoint.lat ?? 0,
      long: selectedParcel?.sourcePoint.lng ?? 0,
      locationId: selectedParcel?.id ?? '',
    },
    {
      query: {
        queryKey: getGetParcelDetailsQueryKey({
          lat: selectedParcel?.sourcePoint.lat ?? 0,
          long: selectedParcel?.sourcePoint.lng ?? 0,
          locationId: selectedParcel?.id ?? '',
        }),
        enabled: Boolean(selectedParcel?.id),
        staleTime: 60_000,
        refetchOnWindowFocus: false,
      },
    },
  );
  const selectedParcelHasListing = selectedParcel ? occupiedParcelIds.has(selectedParcel.id) : false;

  // Debounced autocomplete fetch
  useEffect(() => {
    const q = search.trim();
    if (q.length < 3) { setSuggestions([]); return; }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/autocomplete?search=${encodeURIComponent(q)}`, { signal: ctrl.signal });
        if (!res.ok) return;
        const data = await res.json() as { suggestions: SearchLocation[] };
        setSuggestions(data.suggestions ?? []);
        setSuggestionsOpen(true);
      } catch { /* aborted or network error */ }
    }, 300);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [search]);

  // Close dropdown on click outside
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setSuggestionsOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const handleSelectLocation = (loc: SearchLocation) => {
    const lat = parseFloat(String(loc.map?.latitude ?? '0'));
    const lng = parseFloat(String(loc.map?.longitude ?? '0'));
    setSuggestionsOpen(false);
    setSearch(loc.name ?? '');

    const targetZoom = Math.max(leafletMapRef.current?.getZoom() ?? PARCEL_ZOOM_THRESHOLD, PARCEL_ZOOM_THRESHOLD);
    leafletMapRef.current?.flyTo([lat, lng], targetZoom, { duration: 0.8 });

    const preferListing = (parcel: Parcel) => {
      const hit = listings.find(l => parcelContains(parcel, l.point)) ?? soldListings.find(l => parcelContains(parcel, l.point));
      if (hit) { setSelectedListing(hit); setSelectedParcel(null); return true; }
      return false;
    };

    // Check if the parcel is already loaded in the current viewport
    const alreadyLoaded = parcels.find(p => p.id === loc.locationId) ?? parcels.find(p => parcelContains(p, { lat, lng }));
    if (alreadyLoaded) {
      if (!preferListing(alreadyLoaded)) { setSelectedParcel(alreadyLoaded); setSelectedListing(null); }
      return;
    }

    // Parcel geometry not yet loaded — open the inspector immediately using
    // a centroid-sized placeholder polygon so public-record data is visible
    // right away. pendingParcelId watches for the real geometry to arrive.
    const placeholder: PolygonGeometry = {
      type: 'Polygon',
      coordinates: [[[lng - 0.0001, lat - 0.0001], [lng + 0.0001, lat - 0.0001], [lng + 0.0001, lat + 0.0001], [lng - 0.0001, lat + 0.0001], [lng - 0.0001, lat - 0.0001]]],
    };
    const synthetic: Parcel = {
      id: loc.locationId,
      sourcePoint: { lat, lng },
      feature: { type: 'Feature', geometry: placeholder, properties: { parcelId: loc.locationId } } as ParcelFeature,
      address: loc.name ?? '',
      acreage: String(loc.size ?? '—'),
      owner: String(loc.publicRecord?.ownerFullName ?? 'Owner withheld'),
      landUse: loc.classification ?? loc.subType ?? '—',
      raw: loc as AnyRecord,
    };
    // Check listings against the placeholder box before falling back to parcel view
    if (preferListing(synthetic)) return;
    setSelectedParcel(synthetic);
    setSelectedListing(null);
    setPendingParcelId(loc.locationId);
  };

  // Swap the synthetic placeholder for the real parcel once the parcel-data
  // layer loads it. If a listing now falls inside the real geometry, prefer it.
  useEffect(() => {
    if (!pendingParcelId) return;
    const real = parcels.find(p => p.id === pendingParcelId);
    if (real) {
      const hit = listings.find(l => parcelContains(real, l.point)) ?? soldListings.find(l => parcelContains(real, l.point));
      if (hit) { setSelectedListing(hit); setSelectedParcel(null); }
      else { setSelectedParcel(real); }
      setPendingParcelId(null);
    }
  }, [parcels, pendingParcelId, listings, soldListings]);

  const searchLocation = (event: FormEvent) => {
    event.preventDefault();
    if (suggestions.length > 0) { handleSelectLocation(suggestions[0]); return; }
    // Fallback: fly to Austin if query mentions it
    if (search.toLowerCase().includes('austin')) {
      mapRef.current?.flyTo({ center: [AUSTIN.lng, AUSTIN.lat], zoom: 11.8, duration: 1100 });
      leafletMapRef.current?.flyTo([AUSTIN.lat, AUSTIN.lng], 11.8, { duration: 1.1 });
    }
  };

  useEffect(() => {
    if (!mapContainer.current || mapRef.current || renderer !== 'maplibre') return;
    if (!canUseWebGL()) {
      setRenderer('leaflet');
      return;
    }

    let map: MapLibreMap;
    try {
      map = new maplibregl.Map({
        container: mapContainer.current,
        style: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
        center: [DEFAULT_VIEWPORT.lng, DEFAULT_VIEWPORT.lat],
        zoom: DEFAULT_VIEWPORT.zoom,
        pitch: 0,
        failIfMajorPerformanceCaveat: false,
      } as maplibregl.MapOptions);
    } catch {
      mapContainer.current.innerHTML = '';
      setRenderer('leaflet');
      return;
    }

    const fallbackToLeaflet = () => {
      map.remove();
      mapRef.current = null;
      if (mapContainer.current) mapContainer.current.innerHTML = '';
      setMapReady(false);
      setRenderer('leaflet');
    };

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    map.on('error', fallbackToLeaflet);
    map.on('load', () => {
      map.addSource('parcels', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'parcel-fills',
        type: 'fill',
        source: 'parcels',
        paint: {
          'fill-color': ['case', ['boolean', ['get', 'selected'], false], '#d95e43', ['boolean', ['get', 'occupied'], false], '#dc8a62', '#78b3a0'],
          'fill-opacity': ['case', ['boolean', ['get', 'selected'], false], 0.52, ['boolean', ['get', 'occupied'], false], 0.36, 0.18],
        },
      });
      map.addLayer({
        id: 'parcel-lines',
        type: 'line',
        source: 'parcels',
        paint: { 'line-color': '#2f766e', 'line-width': 1.1, 'line-opacity': 0.6 },
      });
      map.on('click', 'parcel-fills', (event) => {
        const feature = event.features?.[0];
        const id = ((feature as unknown as { properties?: AnyRecord } | undefined)?.properties)?.parcelId;
        if (id) {
          const parcel = parcelsRef.current.find((candidate) => candidate.id === id);
          if (parcel) {
            setSelectedParcel(parcel);
            setSelectedListing(null);
          }
        }
      });
      map.on('mouseenter', 'parcel-fills', () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', 'parcel-fills', () => { map.getCanvas().style.cursor = ''; });
      setMapReady(true);
    });
    map.on('moveend', () => {
      const bounds = map.getBounds();
      if (!bounds) return;
      const center = map.getCenter();
       updateViewport({ lat: center.lat, lng: center.lng, west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth(), zoom: map.getZoom() });
    });
    mapRef.current = map;
    return () => {
      markerRefs.current.forEach((marker) => marker.remove());
      markerRefs.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, [renderer, updateViewport]);

  useEffect(() => {
    if (!mapContainer.current || leafletMapRef.current || renderer !== 'leaflet') return;
    try {
      mapContainer.current.className = 'absolute inset-0';
      const map = L.map(mapContainer.current, { zoomControl: false }).setView([DEFAULT_VIEWPORT.lat, DEFAULT_VIEWPORT.lng], DEFAULT_VIEWPORT.zoom);
      L.control.zoom({ position: 'topright' }).addTo(map);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 20,
        attribution: '© OpenStreetMap contributors',
      }).addTo(map);
      if (mapboxToken) {
        L.tileLayer(
          `https://api.mapbox.com/styles/v1/mapbox/light-v11/tiles/256/{z}/{x}/{y}@2x?access_token=${encodeURIComponent(mapboxToken)}`,
          { maxZoom: 20, attribution: '© Mapbox © OpenStreetMap' },
        ).addTo(map);
      }
      map.on('moveend', () => {
        const bounds = map.getBounds();
        const center = map.getCenter();
        updateViewport({ lat: center.lat, lng: center.lng, west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth(), zoom: map.getZoom() });
      });
      leafletMapRef.current = map;
      setMapReady(true);
      return () => {
        map.stop();
        leafletLayersRef.current?.clearLayers();
        leafletLayersRef.current = null;
        map.remove();
        leafletMapRef.current = null;
        setMapReady(false);
      };
    } catch {
      setMapError(true);
      return undefined;
    }
  }, [mapboxToken, renderer, updateViewport]);

  useEffect(() => {
    const source = mapRef.current?.getSource('parcels') as GeoJSONSource | undefined;
    if (!source || renderer !== 'maplibre') return;
    source.setData({
      type: 'FeatureCollection',
      features: parcelsVisible ? mapParcels.map((parcel) => ({ ...parcel.feature, properties: { parcelId: parcel.id, occupied: occupiedParcelIds.has(parcel.id), selected: selectedParcel?.id === parcel.id } })) : [],
    });
  }, [occupiedParcelIds, mapParcels, parcelsVisible, mapReady, renderer, selectedParcel]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || renderer !== 'maplibre') return;
    markerRefs.current.forEach((marker) => marker.remove());
    markerRefs.current = listings.map((listing) => {
      const element = document.createElement('div');
      const markerRoot = document.createElement('div');
      element.appendChild(markerRoot);
      return new maplibregl.Marker({ element, anchor: 'bottom' }).setLngLat([listing.point.lng, listing.point.lat]).addTo(map);
    });
    markerRefs.current.forEach((marker, index) => {
      const root = marker.getElement().firstElementChild;
      if (root) {
        root.innerHTML = '';
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label', `Select ${listings[index].address}`);
         button.className = 'listing-marker group -translate-x-1/2 -translate-y-full transition-transform duration-200 listing-price-pill listing-price-pill-active';
         button.innerHTML = escapeHtml(listingPriceLabel(listings[index]));
        button.onclick = () => {
          setSelectedListing(listings[index]);
          setSelectedParcel(null);
          mapRef.current?.flyTo({
            center: [listings[index].point.lng, listings[index].point.lat],
            zoom: Math.max(mapRef.current.getZoom(), PARCEL_ZOOM_THRESHOLD),
            duration: 800,
          });
        };
        root.appendChild(button);
      }
    });
  }, [listings, mapReady, renderer]);

  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map || !mapReady || renderer !== 'leaflet') return;
    if (leafletLayersRef.current) {
      leafletLayersRef.current.clearLayers();
      leafletLayersRef.current.remove();
    }
    const layerGroup = L.layerGroup().addTo(map);
    if (parcelsVisible) {
      L.geoJSON(
        {
          type: 'FeatureCollection',
          features: mapParcels.map((parcel) => ({
            ...parcel.feature,
            properties: {
              parcelId: parcel.id,
              occupied: occupiedParcelIds.has(parcel.id),
              soldOccupied: soldOccupiedParcelIds.has(parcel.id),
              selected: selectedParcel?.id === parcel.id,
            },
          })),
        } as GeoJSON.FeatureCollection,
        {
          style: (feature) => {
            const id = feature?.properties?.parcelId as string | undefined;
            const isNew = Boolean(id && !renderedParcelIdsRef.current.has(id));
            const sel = feature?.properties?.selected;
            const occ = feature?.properties?.occupied;
            const sold = feature?.properties?.soldOccupied;
            return {
              color:       sel ? '#a84430' : occ ? '#ae6a4f' : sold ? '#3d7a9e' : '#2f766e',
              weight:      sel ? 2.3 : 1.1,
              fillColor:   sel ? '#d95e43' : occ ? '#dc8a62' : sold ? '#6e9fbe' : '#78b3a0',
              fillOpacity: sel ? 0.52 : occ ? 0.36 : sold ? 0.28 : 0.18,
              className: [sel ? 'parcel-selected' : '', isNew ? 'parcel-new' : ''].filter(Boolean).join(' '),
            };
          },
          onEachFeature: (feature, layer) => {
            layer.on('click', () => {
              const parcel = parcels.find((candidate) => candidate.id === feature.properties?.parcelId);
              if (!parcel) return;
              // Prefer selecting the listing inside this parcel — it carries both
              // MLS and public-record data in a single call. Active listings take
              // priority over sold ones.
              const containedListing =
                listings.find((l) => parcelContains(parcel, l.point)) ??
                soldListings.find((l) => parcelContains(parcel, l.point));
              if (containedListing) {
                leafletMapRef.current?.stop();
                setSelectedListing(containedListing);
                setSelectedParcel(null);
                leafletMapRef.current?.flyTo(
                  [containedListing.point.lat, containedListing.point.lng],
                  Math.max(leafletMapRef.current.getZoom(), PARCEL_ZOOM_THRESHOLD),
                  { duration: 0.6 },
                );
              } else {
                setSelectedParcel(parcel);
                setSelectedListing(null);
              }
            });
          },
        },
      ).addTo(layerGroup);
      // Mark all currently rendered parcels as settled so only genuinely new
      // ones receive the fade-in animation on subsequent data refreshes.
      mapParcels.forEach((p) => renderedParcelIdsRef.current.add(p.id));
    }
    if (clusteringEnabled) {
      // Cluster mode: render server-side cluster bubbles; clicking zooms to bounds.
      // Sizing formula mirrors the reference: 20 + label.length * 4 px
      clusters.forEach((cluster) => {
        const label = String(cluster.count);
        const size = 20 + label.length * 4;
        const icon = L.divIcon({
          html: `<div class="cluster-marker" style="width:${size}px;height:${size}px;font-size:${Math.max(10, size / 3)}px">${label}</div>`,
          className: '',
          iconSize: [size, size],
          iconAnchor: [size / 2, size / 2],
        });
        L.marker([cluster.lat, cluster.lng], { icon })
          .on('click', () => {
            const map = leafletMapRef.current;
            if (!map) return;
            map.stop();
            map.flyToBounds(
              [[cluster.bounds.south, cluster.bounds.west], [cluster.bounds.north, cluster.bounds.east]],
              { padding: [48, 48], animate: true, duration: 0.5 },
            );
          })
          .addTo(layerGroup);
      });
    } else {
      // Sold pins only shown inside the parcel view
      if (parcelsVisible) soldListings.forEach((listing) => {
        L.marker([listing.point.lat, listing.point.lng], { icon: listingPriceIcon(listing, true) }).on('click', () => {
          leafletMapRef.current?.stop();
          setSelectedListing(listing);
          setSelectedParcel(null);
          leafletMapRef.current?.flyTo(
            [listing.point.lat, listing.point.lng],
            Math.max(leafletMapRef.current.getZoom(), PARCEL_ZOOM_THRESHOLD),
            { duration: 0.8 },
          );
        }).addTo(layerGroup);
      });
      listings.forEach((listing) => {
        L.marker([listing.point.lat, listing.point.lng], { icon: listingPriceIcon(listing) }).on('click', () => {
          leafletMapRef.current?.stop();
          setSelectedListing(listing);
          setSelectedParcel(null);
          leafletMapRef.current?.flyTo(
            [listing.point.lat, listing.point.lng],
            Math.max(leafletMapRef.current.getZoom(), PARCEL_ZOOM_THRESHOLD),
            { duration: 0.8 },
          );
        }).addTo(layerGroup);
      });
    }
    leafletLayersRef.current = layerGroup;
  }, [clusteringEnabled, clusters, listings, soldListings, mapReady, occupiedParcelIds, soldOccupiedParcelIds, mapParcels, parcels, parcelsVisible, renderer, selectedParcel]);

  const clearSelection = () => {
    setSelectedListing(null);
    setSelectedParcel(null);
  };
  const selected = selectedListing || selectedParcel;

  return <main className="relative flex min-h-[100dvh] w-full overflow-hidden bg-[#f2eee3] text-[#19363d]">
    <section className="relative flex min-w-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        <div ref={mapContainer} className="absolute inset-0" data-testid="map-container" />
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_46%,transparent_30%,rgba(22,53,61,.07)_100%)]" />
        {!mapReady && !mapError && <MapSkeleton />}
        {mapError && <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#dfe7df]"><div className="mx-5 max-w-sm rounded-xl border border-[#c6d3c6] bg-[#f7f3e8] p-7 text-center shadow-[var(--shadow-md)]"><div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-full bg-[#e7d6c1] text-[#9d644d]"><AlertTriangle size={21} /></div><h2 className="font-display text-lg font-semibold">Map could not start</h2><p className="mt-2 text-sm leading-6 text-[#637c74]">The map renderer did not initialize. Reload to try again.</p></div></div>}

        <div ref={searchContainerRef} className="absolute left-5 top-5 z-[1000] w-[min(390px,calc(100%-40px))] workspace-fade max-md:left-4 max-md:top-4 max-md:w-[calc(100%-32px)]">
          <form onSubmit={searchLocation} className="flex items-center gap-2 rounded-lg border border-[#c9cfc3] bg-[#f7f3e8]/95 px-3 shadow-[var(--shadow-md)] backdrop-blur-md">
            <Search size={17} className="shrink-0 text-[#719087]" />
            <input
              type="search"
              value={search}
              onChange={(e) => { setSearch(e.target.value); if (!e.target.value.trim()) setSuggestions([]); }}
              onFocus={() => { if (suggestions.length > 0) setSuggestionsOpen(true); }}
              onKeyDown={(e) => { if (e.key === 'Escape') { setSuggestionsOpen(false); setSearch(''); setSuggestions([]); } }}
              placeholder="Search address or parcel…"
              className="h-12 min-w-0 flex-1 bg-transparent text-sm text-[#19363d] outline-none placeholder:text-[#8fa098]"
              aria-label="Search map"
              data-testid="input-map-search"
              autoComplete="off"
            />
            {search && <button type="button" onClick={() => { setSearch(''); setSuggestions([]); setSuggestionsOpen(false); }} className="shrink-0 text-[#8fa098] hover:text-[#19363d]" aria-label="Clear search"><X size={15} /></button>}
          </form>
          {suggestionsOpen && suggestions.length > 0 && (
            <div className="mt-1 overflow-hidden rounded-lg border border-[#c9cfc3] bg-[#f7f3e8]/98 shadow-[var(--shadow-md)] backdrop-blur-md">
              {suggestions.slice(0, 8).map((loc) => (
                <button
                  key={loc.locationId}
                  type="button"
                  onClick={() => handleSelectLocation(loc)}
                  className="flex w-full items-start gap-3 border-b border-[#e8e3d6] px-4 py-3 text-left transition last:border-0 hover:bg-[#ecf0e8]"
                >
                  <MapPin size={13} className="mt-0.5 shrink-0 text-[#6a9088]" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-[#19363d]">{loc.name}</div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-[#789087]">
                      {[loc.address?.city, loc.address?.state, loc.address?.zip].filter(Boolean).join(', ')}
                      {loc.classification ? ` · ${loc.classification}` : ''}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
          <div className="mt-2"><span className="rounded-md border border-[#c9cfc3] bg-[#f7f3e8]/90 px-2.5 py-1.5 font-mono text-[9px] tracking-[.12em] text-[#5d7a72] shadow-sm backdrop-blur">BOUND: {viewport.zoom.toFixed(1)}Z</span></div>
        </div>

        <div className="absolute bottom-5 left-5 z-[1000] rounded-lg border border-[#c9cfc3] bg-[#f7f3e8]/95 p-3 shadow-[var(--shadow-sm)] backdrop-blur-md max-md:bottom-4 max-md:left-4" data-testid="legend-map">
          {filtersOpen && <ListingFilterPanel
            filters={listingFilters}
            styles={filterOptionsQuery.data?.styles ?? []}
            stylesLoading={filterOptionsQuery.isLoading}
            stylesError={filterOptionsQuery.isError}
            onChange={(change) => setListingFilters((current) => ({ ...current, ...change }))}
            onReset={() => setListingFilters(DEFAULT_LISTING_FILTERS)}
            onRetryStyles={() => { void filterOptionsQuery.refetch(); }}
          />}
          <div className="mb-2 flex items-center justify-between gap-8">
            <span className="font-display text-xs font-semibold">Map key</span>
            <button type="button" onClick={() => setFiltersOpen((open) => !open)} className={`relative rounded-md p-1.5 transition hover:bg-[#e9efe8] ${filtersOpen ? 'bg-[#e1eee8] text-[#397667]' : 'text-[#80978f]'}`} aria-label={filtersOpen ? 'Close listing filters' : 'Open listing filters'} aria-expanded={filtersOpen} data-testid="button-toggle-filters">
              <SlidersHorizontal size={14} />
              {(listingFilters.style || listingFilters.minBedrooms > 0 || listingFilters.minBaths > 0 || listingFilters.minPrice > 0 || (listingFilters.maxPrice > 0 && listingFilters.maxPrice < PRICE_SLIDER_MAX)) && <Check size={8} className="absolute -right-0.5 -top-0.5 rounded-full bg-[#397667] p-px text-[#fffdf7]" />}
            </button>
          </div>
          <div className="space-y-1.5 text-[11px] text-[#5c746c]">
            <div className="mb-2 font-mono text-[9px] tracking-[.12em] text-[#8fa098]">PINS</div>
            <div className="flex items-center gap-2"><span className="h-3 w-3 rounded-full border-2 border-[#f7f3e8] bg-[#d95e43] shadow-sm" />Active for sale</div>
            <div className="flex items-center gap-2"><span className="h-3 w-3 rounded-full border-2 border-[#d0e4f0] bg-[#5b8db8] shadow-sm" />Recently sold</div>
            <div className="mb-2 mt-3 font-mono text-[9px] tracking-[.12em] text-[#8fa098]">PARCELS</div>
            <div className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm border border-[#ae6a4f] bg-[#dc8a62]/70" />Active for sale</div>
            <div className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm border border-[#3d7a9e] bg-[#6e9fbe]/70" />Recently sold</div>
            <div className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm border border-[#2f766e] bg-[#78b3a0]/60" />No listing</div>
          </div>
        </div>

        {(mapQuery.isFetching || parcelLoading) && <div className="absolute right-5 top-5 z-10 flex items-center gap-2 rounded-full border border-[#c9cfc3] bg-[#f7f3e8]/90 px-3 py-2 font-mono text-[10px] text-[#5c746c] shadow-sm backdrop-blur"><span className="h-1.5 w-1.5 animate-[pulse-dot_1.2s_ease-in-out_infinite] rounded-full bg-[#dca765]" />{parcelLoading ? 'LOADING PARCELS' : 'LOADING RECORDS'}</div>}
        {mapQuery.isError && <div className="absolute left-1/2 top-5 z-10 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-[#e3bcae] bg-[#fff1ea] px-3 py-2 text-xs text-[#9d4f3b] shadow-sm"><AlertTriangle size={15} /><span>Map data unavailable</span><button type="button" onClick={() => mapQuery.refetch()} className="font-semibold underline underline-offset-2" data-testid="button-retry-map">Retry</button></div>}
      </div>
    </section>

    {selected && <aside className="inspector-drawer absolute inset-y-0 right-0 z-[1200] flex min-h-0 w-[min(345px,calc(100vw-24px))] flex-col border-l border-[#d8d2c3] bg-[#f7f3e8] shadow-[var(--shadow-lg)]">
      <div className="flex min-h-[76px] items-center justify-between border-b border-[#d8d2c3] px-5"><div><div className="font-mono text-[9px] tracking-[.17em] text-[#789087]">INSPECTOR</div><div className="mt-1 font-display text-base font-semibold">Selected record</div></div><button type="button" onClick={clearSelection} className="rounded-md p-2 text-[#729087] hover:bg-[#e9e4d8]" aria-label="Close details" data-testid="button-close-details"><X size={18} /></button></div>
      <DetailPanel listing={selectedListing} parcel={selectedParcel} listingParcel={selectedListingParcel} mapboxToken={mapboxToken} listingDetails={listingDetailsQuery.data as AnyRecord | undefined} listingDetailsLoading={listingDetailsQuery.isLoading} listingDetailsError={listingDetailsQuery.isError} parcelDetails={parcelDetailsQuery.data as AnyRecord | undefined} parcelDetailsLoading={parcelDetailsQuery.isLoading} parcelDetailsError={parcelDetailsQuery.isError} parcelHasListing={selectedParcelHasListing} onClear={clearSelection} />
    </aside>}
  </main>;
}

function OverviewPanel({ listings, parcels, parcelsVisible, parcelLoading, threshold, onSelectListing }: { listings: Listing[]; parcels: Parcel[]; parcelsVisible: boolean; parcelLoading: boolean; threshold: number; onSelectListing: (listing: Listing) => void }) {
  return <div className="flex-1 overflow-y-auto px-5 py-5">
    <div className="rounded-lg border border-[#d8d2c3] bg-[#f0ece1] p-4"><div className="flex items-center gap-2 text-[#276d64]"><Activity size={16} /><span className="font-mono text-[10px] tracking-[.13em]">CURRENT VIEWPORT</span></div><div className="mt-4 flex items-end justify-between"><div><div className="font-display text-4xl font-semibold tracking-[-.06em] count-in" data-testid="text-listing-count">{listings.length}</div><div className="mt-1 text-xs text-[#6e867e]">MLS records in view</div></div><div className="text-right font-mono text-[10px] leading-5 text-[#7d948d]">AUSTIN<br />{new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase()}</div></div></div>
    <div className="mt-6 flex items-center justify-between"><span className="font-mono text-[10px] tracking-[.14em] text-[#789087]">LISTING ACTIVITY</span><span className="rounded-full bg-[#e5eee7] px-2 py-1 font-mono text-[9px] text-[#397667]">LIVE</span></div>
    {listings.length === 0 ? <div className="py-12 text-center"><div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-[#e8e3d6] text-[#789087]"><Database size={18} /></div><div className="mt-3 font-display text-sm font-semibold">No listings in view</div><p className="mt-1 text-xs leading-5 text-[#799087]">Pan the map to scan another part of metro Austin.</p></div> : <div className="mt-3 space-y-2">{listings.slice(0, 8).map((listing) => <button key={listing.id} type="button" onClick={() => onSelectListing(listing)} className="group w-full rounded-lg border border-[#ded8ca] bg-[#fbf8f0] p-3 text-left transition hover:-translate-y-0.5 hover:border-[#8fbaab] hover:shadow-[var(--shadow-sm)]" data-testid={`card-listing-${listing.id}`}><div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="truncate text-sm font-semibold text-[#24434a]">{listing.address}</div><div className="mt-1 font-mono text-[10px] text-[#80968e]">{listing.id} · {listing.status}</div></div><span className="shrink-0 font-display text-sm font-semibold text-[#b75d45]">{listing.price}</span></div><div className="mt-3 flex gap-4 font-mono text-[10px] text-[#789087]"><span>{listing.beds} BD</span><span>{listing.baths} BA</span><span>{listing.sqft} SF</span></div></button>)}</div>}
    <div className="mt-7 border-t border-[#d8d2c3] pt-5"><div className="flex items-center justify-between"><span className="font-mono text-[10px] tracking-[.14em] text-[#789087]">PARCEL FABRIC</span><span className={`font-mono text-[9px] ${parcelsVisible ? 'text-[#397667]' : 'text-[#aa7559]'}`}>{parcelsVisible ? parcelLoading ? `${parcels.length} · LOADING` : `${parcels.length} LOADED` : `ZOOM ≥ ${threshold}`}</span></div><p className="mt-2 text-xs leading-5 text-[#789087]">{parcelsVisible ? 'Parcel geometry is active. Terracotta fill marks land with MLS activity.' : 'Zoom closer to inspect parcel geometry and listing-to-land relationships.'}</p></div>
  </div>;
}

function DetailPanel({ listing, parcel, listingParcel, mapboxToken, listingDetails, listingDetailsLoading, listingDetailsError, parcelDetails, parcelDetailsLoading, parcelDetailsError, parcelHasListing, onClear }: { listing: Listing | null; parcel: Parcel | null; listingParcel: Parcel | null; mapboxToken?: string; listingDetails?: AnyRecord; listingDetailsLoading: boolean; listingDetailsError: boolean; parcelDetails?: AnyRecord; parcelDetailsLoading: boolean; parcelDetailsError: boolean; parcelHasListing: boolean; onClear: () => void }) {
  if (hasListing(listing)) return <ListingInspector listing={listing as Listing} parcel={listingParcel} mapboxToken={mapboxToken} listingDetails={listingDetails} loading={listingDetailsLoading} error={listingDetailsError} onClear={onClear} />;
  if (listing) {
    const propertyType = read(listingDetails, ['details.propertyType', 'propertyType'], '—');
    const yearBuilt = read(listingDetails, ['details.yearBuilt', 'yearBuilt'], '—');
    const lotSize = read(listingDetails, ['lot.sqft', 'lot.size', 'lotSize'], '—');
    const listingRows = [['PROPERTY TYPE', propertyType], ['YEAR BUILT', yearBuilt], ['LOT SIZE', lotSize]].filter(([, value]) => value !== '—');
     return <div className="flex-1 overflow-y-auto"><div className="relative h-28 overflow-hidden bg-[#214d52]"><div className="absolute inset-0 opacity-40" style={{ backgroundImage: 'linear-gradient(135deg, transparent 48%, #75a998 49%, transparent 50%), linear-gradient(45deg, transparent 48%, #326d6c 49%, transparent 50%)', backgroundSize: '48px 48px' }} /><div className="absolute bottom-4 left-5 font-mono text-[10px] tracking-[.16em] text-[#b7d5c6]">MLS LISTING / {listing.status.toUpperCase()}</div></div><div className="px-5 py-5"><div className="flex items-start justify-between gap-3"><div><h2 className="font-display text-xl font-semibold leading-tight">{listing.address}</h2><div className="mt-1 font-mono text-[10px] text-[#789087]">{listing.id}{listing.boardId ? ` · BOARD ${listing.boardId}` : ''}</div></div><div className="rounded-full bg-[#f2d4c6] px-2 py-1 font-mono text-[9px] text-[#a3503b]">{listing.status}</div></div><div className="mt-6 font-display text-3xl font-semibold tracking-[-.04em] text-[#b75d45]">{listing.price}</div><div className="mt-5 grid grid-cols-3 border-y border-[#d8d2c3] py-4">{[['BEDS', listing.beds], ['BATHS', listing.baths], ['SQ FT', listing.sqft]].map(([label, value]) => <div key={label}><div className="font-mono text-[9px] tracking-[.1em] text-[#849990]">{label}</div><div className="mt-1 text-sm font-semibold">{value}</div></div>)}</div><div className="mt-6"><div className="font-mono text-[10px] tracking-[.14em] text-[#789087]">PARCEL BOUNDARY</div><ParcelBoundaryMap parcel={listingParcel} listing={listing} mapboxToken={mapboxToken} /></div><div className="mt-6"><div className="font-mono text-[10px] tracking-[.14em] text-[#789087]">MLS RECORD DETAILS</div>{listingDetailsLoading ? <div className="mt-2 rounded-md bg-[#efebe0] px-3 py-2 text-xs text-[#718980]">Loading verified listing details…</div> : listingDetailsError ? <div className="mt-2 rounded-md bg-[#fff1ea] px-3 py-2 text-xs text-[#9d4f3b]">Additional listing details are temporarily unavailable.</div> : listingRows.length > 0 ? <div className="mt-2 space-y-2">{listingRows.map(([label, value]) => <div key={label} className="flex items-center justify-between gap-3 rounded-md bg-[#efebe0] px-3 py-2"><span className="font-mono text-[9px] tracking-[.1em] text-[#849990]">{label}</span><span className="truncate text-xs font-semibold text-[#31575a]">{value}</span></div>)}</div> : <div className="mt-2 rounded-md bg-[#efebe0] px-3 py-2 text-xs text-[#718980]">No additional fields were supplied for this listing.</div>}</div><div className="mt-6"><div className="font-mono text-[10px] tracking-[.14em] text-[#789087]">COORDINATES</div><div className="mt-2 rounded-md bg-[#efebe0] px-3 py-2 font-mono text-[11px] text-[#54736a]">{listing.point.lat.toFixed(5)}° N <span className="px-1 text-[#9aaca3]">/</span> {Math.abs(listing.point.lng).toFixed(5)}° W</div></div><div className="mt-7 rounded-lg border border-[#d8d2c3] bg-[#f0ece1] p-4"><div className="flex gap-2"><Sparkles size={15} className="mt-0.5 text-[#bd7c4f]" /><div><div className="text-xs font-semibold">Land context</div><p className="mt-1 text-xs leading-5 text-[#718980]">Zoom to street level, then select a parcel to inspect its public-record fields.</p></div></div></div><button type="button" onClick={onClear} className="mt-5 flex w-full items-center justify-center gap-2 rounded-md border border-[#c9cfc3] py-2.5 text-xs font-semibold text-[#5c746c] transition hover:bg-[#ebe6da]" data-testid="button-clear-selection"><X size={14} />Clear selection</button></div></div>;
  }
  if (parcel) {
    const parcelRecord = parcelDetails ?? parcel.raw;
    const boundaryLotSize = formatSquareFeet(parcelAreaSqFeet(parcel));
    const publicRecordRows = [
      ['APN', read(parcelRecord, ['publicRecord.apn'], '—')],
      ['OWNER', read(parcelRecord, ['publicRecord.ownerFullName'], parcel.owner)],
      ['ASSESSMENT', formatCurrency(read(parcelRecord, ['publicRecord.assessedValue'], '—'))],
      ['TAX AMOUNT', formatCurrency(read(parcelRecord, ['publicRecord.taxAmount'], '—'))],
      ['YEAR BUILT', read(parcelRecord, ['publicRecord.yearBuiltActual'], '—')],
      ['BUILDING SF', read(parcelRecord, ['publicRecord.totalBuildingSqft'], '—')],
      ['ZONING', read(parcelRecord, ['publicRecord.zoningCode'], '—')],
    ].filter(([, value]) => value !== '—' && value !== 'Owner withheld');
     return <div className="flex-1 overflow-y-auto"><div className="border-b border-[#d8d2c3] bg-[#f7e6dc] px-5 py-6"><div className="flex items-center gap-2 font-mono text-[10px] tracking-[.16em] text-[#a3503b]"><Building2 size={14} />PUBLIC RECORD / SELECTED PARCEL</div><h2 className="mt-4 font-display text-xl font-semibold leading-tight">{parcel.address}</h2><div className="mt-1 font-mono text-[10px] text-[#789087]">{parcel.id}</div></div><div className="px-5 py-5"><div className="grid grid-cols-2 gap-3">{[['ACREAGE', parcel.acreage], ['BOUNDARY SF', boundaryLotSize], ['LAND USE', parcel.landUse]].map(([label, value]) => <div key={label} className="rounded-md bg-[#efebe0] p-3"><div className="font-mono text-[9px] tracking-[.1em] text-[#849990]">{label}</div><div className="mt-1 truncate text-xs font-semibold text-[#31575a]">{value}</div></div>)}</div><div className="mt-6"><div className="font-mono text-[10px] tracking-[.14em] text-[#789087]">PARCEL BOUNDARY</div><ParcelBoundaryMap parcel={parcel} mapboxToken={mapboxToken} /></div><div className="mt-6"><div className="font-mono text-[10px] tracking-[.14em] text-[#789087]">PUBLIC RECORD DETAILS</div>{publicRecordRows.length > 0 ? <div className="mt-2 space-y-2">{publicRecordRows.map(([label, value]) => <div key={label} className="flex items-center justify-between gap-3 rounded-md bg-[#efebe0] px-3 py-2"><span className="font-mono text-[9px] tracking-[.1em] text-[#849990]">{label}</span><span className="truncate text-right text-xs font-semibold text-[#31575a]">{value}</span></div>)}</div> : <div className="mt-2 rounded-md bg-[#efebe0] px-3 py-2 text-xs text-[#718980]">No additional public-record fields were supplied for this parcel.</div>}</div>{parcelHasListing && <div className="mt-5 rounded-lg border border-[#dfbcae] bg-[#f7e6dc] p-4"><div className="flex gap-2 text-[#a3503b]"><MapPin size={15} className="mt-0.5 text-[#a3503b]" /><div><div className="text-xs font-semibold">Listing activity detected</div><p className="mt-1 text-xs leading-5 text-[#966452]">One or more MLS records fall within this parcel geometry.</p></div></div></div>}<button type="button" onClick={onClear} className="mt-5 flex w-full items-center justify-center gap-2 rounded-md border border-[#c9cfc3] py-2.5 text-xs font-semibold text-[#5c746c] transition hover:bg-[#ebe6da]" data-testid="button-clear-parcel-selection"><X size={14} />Clear selection</button></div></div>;
  }
  return null;
}

function PublicRecordSection({ listingDetails, loading }: { listingDetails?: AnyRecord; loading: boolean }) {
  if (loading) return null;
  const locations = Array.isArray(listingDetails?.locations) ? listingDetails.locations as AnyRecord[] : [];
  const records = locations.map((loc) => {
    const pr = (loc.publicRecord ?? {}) as AnyRecord;
    const rows = [
      ['APN',           read(pr, ['apn'])],
      ['COUNTY',        read(loc, ['address.area'])],
      ['OWNER',         read(pr, ['ownerFullName'])],
      ['ASSESSMENT',    formatCurrency(read(pr, ['assessedValue']))],
      ['TAX AMOUNT',    formatCurrency(read(pr, ['taxAmount']))],
      ['YEAR BUILT',    read(pr, ['yearBuiltActual'])],
      ['LOT SF',        read(pr, ['lotSizeSqft', 'lotSizeArea'])],
      ['BUILDING SF',   read(pr, ['totalBuildingSqft'])],
      ['ZONING',        read(pr, ['zoningCode'])],
      ['LEGAL DESC',    read(pr, ['legalDescriptionFull'])],
      ['SUBDIVISION',   read(pr, ['subdivision'])],
    ].filter(([, value]) => value && value !== '—' && value !== 'Owner withheld');
    return { locationId: read(loc, ['locationId']), apn: read(pr, ['apn']), rows };
  }).filter((record) => record.rows.length > 0);
  if (records.length === 0) return null;
  return (
    <div className="mt-6">
      <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-[.14em] text-[#4d7a72]">
        <Building2 size={11} />{records.length === 1 ? 'PUBLIC RECORD' : `MATCHING PUBLIC RECORDS (${records.length})`}
      </div>
      <div className="mt-2 space-y-2">
        {records.map((record, recordIndex) => (
          <div key={`${record.locationId}-${recordIndex}`} className={records.length > 1 ? 'rounded-md border border-[#c9ddd6] p-2' : ''}>
            {records.length > 1 && <div className="mb-2 px-1 font-mono text-[9px] tracking-[.1em] text-[#4d7a72]">RECORD {recordIndex + 1}{record.apn ? ` · APN ${record.apn}` : ''}</div>}
            <div className="space-y-2">
              {record.rows.map(([label, value]) => (
                <div key={`${recordIndex}-${label}`} className="flex items-center justify-between gap-3 rounded-md bg-[#e4eeeb] px-3 py-2">
                  <span className="shrink-0 font-mono text-[9px] tracking-[.1em] text-[#4d7a72]">{label}</span>
                  <span className="truncate text-right text-xs font-semibold text-[#214d45]">{value}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ListingInspector({ listing, parcel, mapboxToken, listingDetails, loading, error, onClear }: { listing: Listing; parcel: Parcel | null; mapboxToken?: string; listingDetails?: AnyRecord; loading: boolean; error: boolean; onClear: () => void }) {
  const [photoIndex, setPhotoIndex] = useState(0);
  useEffect(() => { setPhotoIndex(0); }, [listing.id]);

  const photos = Array.isArray(listingDetails?.images)
    ? listingDetails.images.filter((image): image is string => typeof image === 'string' && image.length > 0).map(photoUrl)
    : [];
  const currentPhoto = photos.length > 0 ? photos[photoIndex % photos.length] : null;
  const verifiedAddress = listingAddressFrom(listingDetails);
  const address = verifiedAddress === 'Unlisted address' ? listing.address : verifiedAddress;
  const beds = detailCount(listingDetails ?? {}, ['details.numBedrooms'], ['details.numBedroomsPlus'], listing.beds);
  const baths = detailCount(listingDetails ?? {}, ['details.numBathrooms'], ['details.numBathroomsPlus'], listing.baths);
  const sqft = read(listingDetails, ['details.sqft'], listing.sqft);
  const propertyType = read(listingDetails, ['details.propertyType', 'propertyType'], '—');
  const yearBuilt = read(listingDetails, ['details.yearBuilt', 'yearBuilt'], '—');
  const description = read(listingDetails, ['details.description', 'description']);
  const boundaryLotSize = parcel ? formatSquareFeet(parcelAreaSqFeet(parcel)) : null;

  return <div className="flex-1 overflow-y-auto" data-testid="listing-inspector">
    <div className="relative h-56 overflow-hidden bg-[#214d52]">
      {currentPhoto ? <img src={currentPhoto} alt={`Property at ${address}`} className="h-full w-full object-cover" onError={(event) => { event.currentTarget.style.display = 'none'; }} /> : <div className="absolute inset-0 opacity-40" style={{ backgroundImage: 'linear-gradient(135deg, transparent 48%, #75a998 49%, transparent 50%), linear-gradient(45deg, transparent 48%, #326d6c 49%, transparent 50%)', backgroundSize: '48px 48px' }} />}
      <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#102b30]/80 to-transparent" />
      <div className="absolute bottom-4 left-5 font-mono text-[10px] tracking-[.16em] text-[#f4f4ea]">MLS LISTING / {listing.status.toUpperCase()}</div>
      {photos.length > 1 && <>
        <button type="button" onClick={() => setPhotoIndex((index) => (index - 1 + photos.length) % photos.length)} className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-[#102b30]/75 p-2 text-white transition hover:bg-[#102b30]" aria-label="Previous listing photo" data-testid="button-listing-photo-prev"><ChevronLeft size={18} /></button>
        <button type="button" onClick={() => setPhotoIndex((index) => (index + 1) % photos.length)} className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-[#102b30]/75 p-2 text-white transition hover:bg-[#102b30]" aria-label="Next listing photo" data-testid="button-listing-photo-next"><ChevronRight size={18} /></button>
        <div className="absolute right-4 top-4 rounded-full bg-[#102b30]/75 px-2.5 py-1 font-mono text-[9px] tracking-[.1em] text-white">{(photoIndex % photos.length) + 1} / {photos.length}</div>
      </>}
    </div>
    <div className="px-5 py-5">
      <div className="flex items-start justify-between gap-3"><div><h2 className="font-display text-xl font-semibold leading-tight">{address}</h2><div className="mt-1 font-mono text-[10px] text-[#789087]">{listing.id}{listing.boardId ? ` · BOARD ${listing.boardId}` : ''}</div></div><div className="rounded-full bg-[#f2d4c6] px-2 py-1 font-mono text-[9px] text-[#a3503b]">{listing.status}</div></div>
      {listing.lastStatus === 'Sld' ? (
        <div className="mt-6">
          <div className="font-mono text-[9px] tracking-[.1em] text-[#849990]">SOLD PRICE</div>
          <div className="font-display text-3xl font-semibold tracking-[-.04em] text-[#5b8db8]">
            {loading ? '—' : listingDetails?.soldPrice ? formatCurrency(String(listingDetails.soldPrice)) : '—'}
          </div>
          <div className="mt-1.5 font-mono text-[10px] text-[#849990]">Listed at <span className="font-semibold text-[#5c746c]">{listing.price}</span></div>
        </div>
      ) : (
        <div className="mt-6 font-display text-3xl font-semibold tracking-[-.04em] text-[#b75d45]">{listing.price}</div>
      )}
      <div className="mt-5 grid grid-cols-3 border-y border-[#d8d2c3] py-4">{[['BEDS', beds], ['BATHS', baths], ['SQ FT', sqft]].map(([label, value]) => <div key={label}><div className="font-mono text-[9px] tracking-[.1em] text-[#849990]">{label}</div><div className="mt-1 text-sm font-semibold">{value}</div></div>)}</div>
      <div className="mt-6"><div className="font-mono text-[10px] tracking-[.14em] text-[#789087]">PARCEL BOUNDARY</div><ParcelBoundaryMap parcel={parcel} listing={listing} mapboxToken={mapboxToken} />{boundaryLotSize && <div className="mt-2 flex items-center justify-between rounded-md bg-[#e4eeeb] px-3 py-2"><span className="font-mono text-[9px] tracking-[.1em] text-[#4d7a72]">BOUNDARY-DERIVED LOT SIZE</span><span className="text-xs font-semibold text-[#214d45]">{boundaryLotSize}</span></div>}</div>
      {listing.lastStatus === 'Sld' && !loading && (() => {
        const fmtDate = (raw: string) => { const d = new Date(raw); return isNaN(d.getTime()) ? raw : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }); };
        const soldDate = (() => { const v = read(listingDetails ?? {}, ['soldDate']); return v ? fmtDate(v) : ''; })();
        const closeDate = (() => { const v = read(listingDetails ?? {}, ['closeDate', 'closingDate']); return v ? fmtDate(v) : ''; })();
        const rows = [['SOLD DATE', soldDate], ['CLOSE DATE', closeDate]].filter(([, v]) => v);
        if (!rows.length) return null;
        return <div className="mt-3 space-y-2">{rows.map(([label, value]) => <div key={label} className="flex items-center justify-between gap-3 rounded-md bg-[#deeaf5] px-3 py-2"><span className="font-mono text-[9px] tracking-[.1em] text-[#3d6a8f]">{label}</span><span className="text-xs font-semibold text-[#1e4a6e]">{value}</span></div>)}</div>;
      })()}
      <div className="mt-6"><div className="font-mono text-[10px] tracking-[.14em] text-[#789087]">MLS RECORD DETAILS</div>{loading ? <div className="mt-2 rounded-md bg-[#efebe0] px-3 py-2 text-xs text-[#718980]">Loading verified listing details…</div> : error ? <div className="mt-2 rounded-md bg-[#fff1ea] px-3 py-2 text-xs text-[#9d4f3b]">Additional listing details are temporarily unavailable.</div> : <div className="mt-2 space-y-2">{[['PROPERTY TYPE', propertyType], ['YEAR BUILT', yearBuilt]].filter(([, value]) => value !== '—').map(([label, value]) => <div key={label} className="flex items-center justify-between gap-3 rounded-md bg-[#efebe0] px-3 py-2"><span className="font-mono text-[9px] tracking-[.1em] text-[#849990]">{label}</span><span className="truncate text-xs font-semibold text-[#31575a]">{value}</span></div>)}</div>}</div>
      {description && <div className="mt-6"><div className="font-mono text-[10px] tracking-[.14em] text-[#789087]">DESCRIPTION</div><p className="mt-2 text-xs leading-5 text-[#54736a]">{description}</p></div>}
      <PublicRecordSection listingDetails={listingDetails} loading={loading} />
      <div className="mt-6"><div className="font-mono text-[10px] tracking-[.14em] text-[#789087]">COORDINATES</div><div className="mt-2 rounded-md bg-[#efebe0] px-3 py-2 font-mono text-[11px] text-[#54736a]">{listing.point.lat.toFixed(5)}° N <span className="px-1 text-[#9aaca3]">/</span> {Math.abs(listing.point.lng).toFixed(5)}° W</div></div>
      <button type="button" onClick={onClear} className="mt-6 flex w-full items-center justify-center gap-2 rounded-md border border-[#c9cfc3] py-2.5 text-xs font-semibold text-[#5c746c] transition hover:bg-[#ebe6da]" data-testid="button-clear-selection"><X size={14} />Clear selection</button>
    </div>
  </div>;
}