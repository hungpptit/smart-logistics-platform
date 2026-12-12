/**
 * Chart palette (validated with the dataviz validator, light surface #fff):
 * blue / aqua categorical slots + reserved status colours.
 */
export const VIZ = {
  created: '#257de0',
  delivered: '#00b894',
  failed: '#dc3c3d',
  grid: '#e7e7e7',
  axis: '#666666',
  ink: '#191919',
  muted: '#c9ced6',
  status: { good: '#0aac23', warning: '#fbb315', serious: '#f18a59', critical: '#dc3c3d' },
  /** Sequential blue ramp, light → dark. */
  seq: ['#eef5fe', '#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'],
  /** Ordinal ramp for funnel stages (starts at step 250 so every step clears 2:1). */
  ordinal: ['#84b9f3', '#519ced', '#257de0', '#1b64be', '#0f4a96'],
};
