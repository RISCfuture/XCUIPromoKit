import type { SceneChange } from './snap.ts';
import type { Take } from './take.ts';

type Segment = Take['segments'][number];

export type ActivityOptions = {
  /** The least scdet score that counts as a change of screen. A tab switch scores about 7. */
  threshold: number;
  /** How far before and after an action to look for the screen change it caused, in seconds. */
  reach: number;
};

export const defaultActivityOptions: ActivityOptions = { threshold: 5, reach: 2 };

/**
 * The least difference, in luma levels, between consecutive frames that counts as the screen
 * changing. A still screen's frames differ by about 2 through compression; a switch flipping
 * differs by tens.
 */
export const motionThreshold = 6;

/**
 * The least average difference, in luma levels, between consecutive frames across the box around
 * a touch that counts as the app responding to it. Compression leaves about 0, and a shimmer
 * passing through the box measured under 2; a button's highlight measured about 5, and a sheet
 * rising tens.
 */
export const touchMotionThreshold = 3;

/** The side of the box around a touch that its response is looked for in, over the frame's width. */
export const touchBox = 0.12;

/**
 * Reads the output of `tblend=all_mode=difference,signalstats,metadata=print:key=…`: the times
 * of frames that differ from the one before, by the frame's largest difference (`YMAX`) or its
 * average (`YAVG`). ffmpeg writes a tiny average in exponent notation, such as `8.01154e-05`.
 */
export function parseMotion(
  output: string,
  threshold = motionThreshold,
  statistic: 'YMAX' | 'YAVG' = 'YMAX'
): number[] {
  const moving: number[] = [];
  const pattern = new RegExp(`signalstats\\.${statistic}=([\\d.]+(?:e[-+]?\\d+)?)`);
  let time: number | undefined;
  for (const line of output.split('\n')) {
    const frame = /pts_time:([\d.]+)/.exec(line);
    const difference = pattern.exec(line);
    if (frame?.[1]) time = Number(frame[1]);
    else if (difference?.[1] && time !== undefined && Number(difference[1]) >= threshold) {
      moving.push(time);
    }
  }
  return moving;
}

/**
 * How far the footage runs behind the test's clock: the median, over the actions that bring on
 * each scene after the first, of how far outside the action's window its change of screen falls.
 * An action's change is the one nearest its window, so a stronger change that a later action
 * caused within reach, such as a keyboard rising, isn't taken for it. `undefined` when no such
 * change shows up.
 */
export function estimateLag(
  take: Take,
  changes: SceneChange[],
  options = defaultActivityOptions
): number | undefined {
  const gaps = scenesOpeningActivities(take).flatMap(({ start, end }) => {
    const nearest = changes
      .filter(({ time, score }) => score >= options.threshold && reaches(time, start, end, options))
      .map((change) => ({ change, gap: gapOutside(change.time, start, end) }))
      .reduce<{ change: SceneChange; gap: number } | undefined>(
        (best, candidate) => (best && closerOrStronger(best, candidate) ? best : candidate),
        undefined
      );
    return nearest ? [nearest.gap] : [];
  });
  return median(gaps);
}

/** Whether `time` falls within `options.reach` of the window `[start, end]`. */
function reaches(time: number, start: number, end: number, options: ActivityOptions) {
  return time >= start - options.reach && time <= end + options.reach;
}

/** How far `time` falls outside `[start, end]`, negative before it. */
function gapOutside(time: number, start: number, end: number) {
  return Math.min(0, time - start) + Math.max(0, time - end);
}

/** Whether `best` is nearer its action than `candidate`, or as near and stronger. */
function closerOrStronger(
  best: { change: SceneChange; gap: number },
  candidate: { change: SceneChange; gap: number }
) {
  const distance = Math.abs(best.gap) - Math.abs(candidate.gap);
  return distance < 0 || (distance === 0 && best.change.score >= candidate.change.score);
}

/** The activity of each scene's first action, for every scene after the first. */
function scenesOpeningActivities(take: Take) {
  const openings = new Map<string, NonNullable<Segment['activity']>>();
  for (const { scene, activity } of take.segments) {
    if (activity && !openings.has(scene)) openings.set(scene, activity);
  }
  const first = take.segments[0]?.scene;
  return [...openings].filter(([scene]) => scene !== first).map(([, activity]) => activity);
}

function median(values: number[]): number | undefined {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return undefined;
  return sorted.length % 2
    ? sorted[middle]
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** The take with every time moved `lag` seconds later, onto the footage's clock. */
export function shiftTake(take: Take, lag: number): Take {
  const shift = (time: number) => Math.max(0, time + lag);
  return {
    ...take,
    segments: take.segments.map((segment) => ({
      ...segment,
      start: shift(segment.start),
      end: shift(segment.end),
      ...(segment.activity && {
        activity: {
          ...segment.activity,
          start: shift(segment.activity.start),
          end: shift(segment.activity.end),
        },
      }),
    })),
    taps: take.taps.map((tap) => ({ ...tap, time: shift(tap.time) })),
    drags: take.drags.map((drag) => ({ ...drag, start: shift(drag.start) })),
    heldFrames: take.heldFrames.map((held) => ({
      ...held,
      start: shift(held.start),
      end: shift(held.end),
    })),
  };
}

/** Whether `segment`'s action made `tap`: the tap is in its scene, after the action began. */
function madeBy(
  tap: Take['taps'][number],
  segment: Segment
): segment is Segment & {
  activity: NonNullable<Segment['activity']>;
} {
  const { activity } = segment;
  return (
    activity !== undefined &&
    tap.scene === segment.scene &&
    tap.time >= activity.start &&
    tap.time <= segment.end
  );
}

/** For each tap, the window of the action that made it, if any; the last such action's. */
export function tapActivities(take: Take): (NonNullable<Segment['activity']> | undefined)[] {
  return take.taps.map(
    (tap) => take.segments.findLast((segment) => madeBy(tap, segment))?.activity
  );
}

/**
 * Narrows each action's stretch to what it changed on screen: from its landing before the first
 * moving frame during the action to its settle after the last. A tap made by the action is marked
 * at the first frame during the action that changed around the touch, from `movingNearTaps` (one
 * list for each tap), or failing that at the first moving frame anywhere, and a drag starts
 * moving at the first moving frame. Looking near the touch keeps a tap's mark on the app's
 * response when something else on screen, such as a shimmer or a playing video, keeps changing.
 * Stretches whose action changed nothing keep the times the test gave them. Expects a take
 * already on the footage's clock.
 */
export function narrowToMotion(
  take: Take,
  moving: number[],
  movingNearTaps: (number[] | undefined)[] = []
): Take {
  const taps = [...take.taps];
  const drags = [...take.drags];
  const segments = take.segments.map((segment) => {
    const { activity } = segment;
    if (!activity) return segment;
    const during = moving.filter((time) => time >= activity.start && time <= activity.end);
    const first = during[0];
    const last = during.at(-1);
    if (first === undefined || last === undefined) return segment;

    taps.forEach((tap, index) => {
      if (madeBy(tap, segment)) {
        const nearTouch = movingNearTaps[index]?.find(
          (time) => time >= activity.start && time <= activity.end
        );
        taps[index] = { ...tap, time: nearTouch ?? first };
      }
    });
    drags.forEach((drag, index) => {
      const lift = drag.start + drag.duration + drag.hold;
      if (drag.scene === segment.scene && lift >= activity.start && lift <= segment.end) {
        drags[index] = { ...drag, start: first };
      }
    });
    return {
      ...segment,
      start: Math.max(0, first - activity.landing),
      end: last + activity.settle,
    };
  });
  return { ...take, segments, taps, drags };
}

/**
 * The actions whose window shows no change on screen. An action kept with `keepTail` always
 * changes something, so none showing means the recorder dropped the frames.
 */
export function unchangedActions(take: Take, moving: number[]): { scene: string; time: number }[] {
  return take.segments.flatMap(({ scene, activity }) => {
    if (!activity) return [];
    const changed = moving.some((time) => time >= activity.start && time <= activity.end);
    return changed ? [] : [{ scene, time: activity.start }];
  });
}
