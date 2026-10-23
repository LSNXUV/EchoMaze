/** Objective bearing is straight-line guidance, never a revealed maze route. */
export interface ExitNavigation {
  distanceM: number;
  bearingRadians: number;
  bearingDegrees: number;
  direction: string;
  arrived: boolean;
}

export function exitNavigation(px: number, pz: number, yaw: number, ex: number, ez: number): ExitNavigation {
  const dx = ex - px, dz = ez - pz;
  const distanceM = Math.hypot(dx, dz);
  if (![px, pz, yaw, ex, ez].every(Number.isFinite)) throw new Error('Invalid objective coordinates');
  const arrived = distanceM < 0.8;
  // Forward is (-sin yaw, -cos yaw); clockwise screen angle starts from up.
  const right = dx * Math.cos(yaw) - dz * Math.sin(yaw);
  const down = dx * Math.sin(yaw) + dz * Math.cos(yaw);
  const bearingRadians = arrived ? 0 : Math.atan2(right, -down);
  const sector = (Math.round(bearingRadians / (Math.PI / 4)) + 8) % 8;
  const names = ['前方', '右前方', '右侧', '右后方', '后方', '左后方', '左侧', '左前方'];
  return { distanceM, bearingRadians, bearingDegrees: bearingRadians * 180 / Math.PI,
    direction: arrived ? '已到终点' : names[sector], arrived };
}
