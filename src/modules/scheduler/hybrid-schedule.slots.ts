import { slotFinder, TimeInterval } from "./index";
import { parseHHMMToMinutes } from "./hybrid-schedule.types";

export interface RoutineLike {
  _id?: unknown;
  title?: string;
  startTime: string;
  endTime: string;
  daysOfWeek?: number[];
  excludedDates?: string[];
  allowTaskOverlap?: boolean;
  linkedTeamIds?: unknown[];
}

export interface TaskSlotConstraints {
  /** Busy slots ưu tiên (với task nhóm có Routine gắn linkedTeamIds, chỉ mở khung giờ Routine đó) */
  primaryBusySlots: TimeInterval[];
  /** Busy slots dự phòng (mở rộng thêm FreeTime nếu khung Routine nhóm đã kín) */
  fallbackBusySlots: TimeInterval[];
  /** Tên các Routine nhóm khớp (nếu có) để gắn vào lý do xếp lịch */
  matchedRoutineTitles: string[];
}

function toDateAtMinute(baseDate: Date, minute: number): Date {
  const d = new Date(baseDate);
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  d.setHours(h, m, 0, 0);
  return d;
}

/**
 * Chuyển danh sách slot rảnh (FreeTime) thành các khoảng BẬN bù (complement) trong [00:00, 24:00].
 */
export function buildOutsideAvailabilityBusySlots(
  date: Date,
  availableSlots: Array<{ start: string; end: string }>,
): TimeInterval[] {
  const normalized = (Array.isArray(availableSlots) ? availableSlots : [])
    .map((slot) => ({
      start: parseHHMMToMinutes(slot.start),
      end: parseHHMMToMinutes(slot.end),
    }))
    .filter((slot) => slot.start >= 0 && slot.end > slot.start)
    .sort((a, b) => a.start - b.start);

  if (normalized.length === 0) {
    const dayStart = new Date(date);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(date);
    dayEnd.setHours(24, 0, 0, 0);
    return [{ start: dayStart, end: dayEnd, taskId: "UNAVAILABLE" }];
  }

  const blocked: TimeInterval[] = [];
  let cursor = 0;

  for (const slot of normalized) {
    if (slot.start > cursor) {
      blocked.push({
        start: toDateAtMinute(date, cursor),
        end: toDateAtMinute(date, slot.start),
        taskId: "UNAVAILABLE",
      });
    }
    cursor = Math.max(cursor, slot.end);
  }

  if (cursor < 24 * 60) {
    blocked.push({
      start: toDateAtMinute(date, cursor),
      end: toDateAtMinute(date, 24 * 60),
      taskId: "UNAVAILABLE",
    });
  }

  return blocked;
}

/**
 * Trừ danh sách khoảng mở (openWindows) ra khỏi tập busySlots (vd: mở khung "đi làm" cho task nhóm).
 */
export function carveOpenWindowsFromBusySlots(
  busySlots: TimeInterval[],
  openWindows: TimeInterval[],
): TimeInterval[] {
  if (openWindows.length === 0) return [...busySlots];
  let result = [...busySlots];

  for (const open of openWindows) {
    const openStart = open.start.getTime();
    const openEnd = open.end.getTime();
    const next: TimeInterval[] = [];

    for (const busy of result) {
      const bStart = busy.start.getTime();
      const bEnd = busy.end.getTime();
      if (openEnd <= bStart || openStart >= bEnd) {
        next.push(busy);
        continue;
      }
      if (openStart > bStart) {
        next.push({
          start: new Date(bStart),
          end: new Date(openStart),
          taskId: busy.taskId,
        });
      }
      if (openEnd < bEnd) {
        next.push({
          start: new Date(openEnd),
          end: new Date(bEnd),
          taskId: busy.taskId,
        });
      }
    }
    result = next;
  }

  return result;
}

/**
 * Trả về khoảng thời gian thực tế trong ngày cho từng Routine đang hoạt động.
 */
export function resolveActiveRoutinesForDate(
  date: Date,
  dateStr: string,
  routines: RoutineLike[],
): Array<{
  routine: RoutineLike;
  interval: TimeInterval;
  linkedTeamIdSet: Set<string>;
}> {
  const dayNum = date.getDay() === 0 ? 7 : date.getDay(); // 1=T2..7=CN
  const active: Array<{
    routine: RoutineLike;
    interval: TimeInterval;
    linkedTeamIdSet: Set<string>;
  }> = [];

  for (const r of routines) {
    if (Array.isArray(r.daysOfWeek) && r.daysOfWeek.length > 0 && !r.daysOfWeek.includes(dayNum)) {
      continue;
    }
    if (r.excludedDates && r.excludedDates.includes(dateStr)) continue;

    const startMin = parseHHMMToMinutes(r.startTime);
    const endMin = parseHHMMToMinutes(r.endTime);
    if (startMin < 0 || endMin <= startMin) continue;

    const rStart = toDateAtMinute(date, startMin);
    const rEnd = toDateAtMinute(date, endMin);
    const linkedTeamIdSet = new Set(
      (r.linkedTeamIds || []).map((id) => String(id)),
    );

    active.push({
      routine: r,
      interval: {
        start: rStart,
        end: rEnd,
        taskId: `ROUTINE_${String(r._id || r.title || "")}`,
      },
      linkedTeamIdSet,
    });
  }

  return active;
}

/**
 * Khép kín quy tắc Routine ↔ Multi-Team Work Block:
 * - Task nhóm thuộc `routine.linkedTeamIds`:
 *   + primaryBusySlots: chỉ mở khung giờ của các Routine gắn nhóm đó (trừ lịch đã đặt),
 *     để việc công ty/nhóm ưu tiên nằm gọn trong giờ "đi làm" ngay cả khi FreeTime chỉ mở buổi tối.
 *   + fallbackBusySlots: mở cả khung giờ Routine gắn nhóm lẫn FreeTime (tránh trễ deadline khi giờ làm đã kín).
 * - Task cá nhân (hoặc task nhóm không gắn Routine nào):
 *   + Chặn mọi Routine có `allowTaskOverlap === false` (kể cả "đi làm") để việc cá nhân không tràn vào giờ làm.
 */
export function buildTaskSlotConstraintsForDate(params: {
  date: Date;
  dateStr: string;
  task: any;
  scheduledBusySlots: TimeInterval[];
  outsideAvailabilityBusySlots: TimeInterval[];
  userRoutines: RoutineLike[];
}): TaskSlotConstraints {
  const {
    date,
    dateStr,
    task,
    scheduledBusySlots,
    outsideAvailabilityBusySlots,
    userRoutines,
  } = params;

  const taskTeamId = task?.teamAssignment?.teamId
    ? String(task.teamAssignment.teamId)
    : null;

  const activeRoutines = resolveActiveRoutinesForDate(
    date,
    dateStr,
    userRoutines,
  );

  const matchedTeamWindows: TimeInterval[] = [];
  const matchedRoutineTitles: string[] = [];
  const blockingRoutineSlots: TimeInterval[] = [];

  for (const item of activeRoutines) {
    const isLinkedForThisTask = Boolean(
      taskTeamId && item.linkedTeamIdSet.has(taskTeamId),
    );
    if (isLinkedForThisTask) {
      matchedTeamWindows.push(item.interval);
      if (item.routine.title) matchedRoutineTitles.push(item.routine.title);
      continue;
    }
    if (!item.routine.allowTaskOverlap) {
      blockingRoutineSlots.push(item.interval);
    }
  }

  if (matchedTeamWindows.length > 0) {
    const dayStart = new Date(date);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(date);
    dayEnd.setHours(24, 0, 0, 0);

    // Primary: chỉ mở đúng khung giờ Routine gắn nhóm (trừ lịch đã đặt và các routine chặn khác)
    const outsideTeamWindows = carveOpenWindowsFromBusySlots(
      [{ start: dayStart, end: dayEnd, taskId: "OUTSIDE_TEAM_ROUTINE" }],
      matchedTeamWindows,
    );
    const primaryBusySlots = [
      ...scheduledBusySlots,
      ...blockingRoutineSlots,
      ...outsideTeamWindows,
    ];

    // Fallback: mở cả khung Routine gắn nhóm + FreeTime cá nhân (nếu deadline gấp mà giờ làm đã kín)
    const carvedAvailabilityBusy = carveOpenWindowsFromBusySlots(
      outsideAvailabilityBusySlots,
      matchedTeamWindows,
    );
    const fallbackBusySlots = [
      ...scheduledBusySlots,
      ...blockingRoutineSlots,
      ...carvedAvailabilityBusy,
    ];

    return {
      primaryBusySlots,
      fallbackBusySlots,
      matchedRoutineTitles,
    };
  }

  // Task cá nhân hoặc task nhóm không gắn Routine nào → giữ nguyên chặn giờ đi làm
  const standardBusySlots = [
    ...scheduledBusySlots,
    ...outsideAvailabilityBusySlots,
    ...blockingRoutineSlots,
  ];
  return {
    primaryBusySlots: standardBusySlots,
    fallbackBusySlots: standardBusySlots,
    matchedRoutineTitles: [],
  };
}

export function findOptimalSlotWithFallback(
  params: Omit<
    Parameters<typeof slotFinder.findOptimalSlot>[0],
    "taskDuration"
  > & {
    preferredDuration: number;
    minDuration: number;
    stepMinutes: number;
  },
) {
  const step = Math.max(1, Math.floor(params.stepMinutes));
  const min = Math.max(1, Math.floor(params.minDuration));
  let duration = Math.floor(params.preferredDuration);

  while (duration >= min) {
    const slot = slotFinder.findOptimalSlot({
      taskDuration: duration,
      preferredTimeOfDay: params.preferredTimeOfDay,
      productivityScores: params.productivityScores,
      busySlots: params.busySlots,
      date: params.date,
      workHours: params.workHours,
      currentTime: params.currentTime,
    });
    if (slot) {
      return { slot, duration };
    }
    duration -= step;
  }

  return { slot: null as any, duration: 0 };
}
