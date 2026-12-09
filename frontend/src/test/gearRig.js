// The gear's test ladder: three renditions (240p, 360p, 480p) and the same with 720p, with the hls.js settings the gear
// reads (gearing-plan.md, G4a1). The closed loop built on them is `gearLoop.js`.
export const RENDITIONS = [
  { id: '240p', height: 240, bitrate: 324000 },
  { id: '360p', height: 360, bitrate: 702000 },
  { id: '480p', height: 480, bitrate: 1220400 },
];
// r(c) = averageBitrate × 1.08: 324, 702 and 1,220.4 kbit/s.
export const LEVELS = [
  { height: 240, bitrate: 324000, averageBitrate: 300000, maxBitrate: 324000 },
  { height: 360, bitrate: 702000, averageBitrate: 650000, maxBitrate: 702000 },
  { height: 480, bitrate: 1220400, averageBitrate: 1130000, maxBitrate: 1220400 },
];
// The same ladder with 720p above it (r 3,024 kbit/s, hls.js's depth 258 s): a home and hotel rung, off the train.
export const RENDITIONS_720 = [...RENDITIONS, { id: '720p', height: 720, bitrate: 3100000 }];
export const LEVELS_720 = [
  ...LEVELS,
  { height: 720, bitrate: 3100000, averageBitrate: 2800000, maxBitrate: 3100000 },
];
export const HLS_CONFIG = {
  maxMaxBufferLength: 480,
  maxBufferLength: 120,
  maxBufferSize: 100_000_000,
};
