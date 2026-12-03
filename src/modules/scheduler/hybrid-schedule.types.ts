export type EstimationMethod =
  | "user"
  | "ai"
  | "heuristic"
  | "hybrid"
  | "default";

export interface TaskEstimationMeta {
  taskId: string;
  method: EstimationMethod;
  confidence: number; // 0-1
  estimatedFields: string[]; // which fields were auto-filled
  heuristicDuration?: number;
  aiDifficulty?: "easy" | "medium" | "hard";
  aiMultiplier?: number;
  factors?: {
    baseEstimate?: number;
    priorityMultiplier?: number;
    keywordMultiplier?: number;
    levelMultiplier?: number;
    historyMultiplier?: number;
  };
  finalDuration: number;
  finalDailyTarget: number;
  finalDailyMin: number;
}

export interface AssigneeProfile {
  teamType?: "student" | "company";
  industryCode?: string;
  industryLabel?: string;
  positionCode?: string;
  positionLabel?: string;
  levelCode?: string;
  levelLabel?: string;
  /** Hệ số năng lực: <1 nhanh hơn, >1 chậm hơn middle=1 */
  levelMultiplier: number;
}

export interface PersonalizationInsight {
  multiplier: number;
  sampleSize: number;
  avgRatio: number;
}

export interface ScheduleWarning {
  taskId: string;
  title: string;
  feasible: boolean;
  daysLeft: number;
  maxPossibleHours: number;
  requiredHours: number;
  shortfallHours: number;
  message: string;
}

export interface SchedulePlanInput {
  taskIds: string[];
  startDate: Date;
  schedulingStrategy?: "sequential" | "parallel" | "balanced";
  distributionPattern?: "front-load" | "even" | "adaptive";
}

export interface SchedulePlanResult {
  schedule: {
    day: string;
    date: string;
    tasks: {
      sessionId: string;
      taskId: string;
      title: string;
      priority: string;
      suggestedTime: string;
      reason: string;
      createSubtask: boolean;
      algorithmUsed: string;
      productivityScore?: number;
    }[];
  }[];
  totalTasks: number;
  suggestedOrder: string[];
  personalizationNote: string;
  stats: {
    aiConflictsDetected: number;
    autoRescheduled: number;
    productivityOptimized: number;
  };
  warnings?: ScheduleWarning[];
  estimationMetadata?: TaskEstimationMeta[];
}

export function parseHHMMToMinutes(time: string): number {
  const [h, m] = String(time)
    .split(":")
    .map((x) => parseInt(x, 10));
  if (Number.isNaN(h) || Number.isNaN(m)) return -1;
  if (h < 0 || h > 23 || m < 0 || m > 59) return -1;
  return h * 60 + m;
}

export function getDayOfWeek(dateStr: string): string {
  const days = [
    "Chủ Nhật",
    "Thứ Hai",
    "Thứ Ba",
    "Thứ Tư",
    "Thứ Năm",
    "Thứ Sáu",
    "Thứ Bảy",
  ];
  const date = new Date(`${dateStr}T00:00:00`);
  return days[date.getDay()];
}

export function formatTimeRange(start: Date, end: Date): string {
  const formatTime = (d: Date) =>
    `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${formatTime(start)} - ${formatTime(end)}`;
}

export function toLocalDateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isValidDateValue(
  value: unknown,
): value is Date | string | number {
  if (value === undefined || value === null) return false;
  const date = new Date(value as any);
  return !Number.isNaN(date.getTime());
}

export function roundToNearest5(value: number): number {
  return Math.round(value / 5) * 5;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function getTaskStartDateStr(task: any): string | null {
  const rawStartAt = task?.startAt ?? task?.teamAssignment?.startAt;
  if (!isValidDateValue(rawStartAt)) return null;
  return toLocalDateStr(new Date(rawStartAt));
}

export function priorityWeight(priority: unknown): number {
  switch (String(priority || "").toLowerCase()) {
    case "urgent":
      return 4;
    case "high":
    case "cao":
      return 3;
    case "medium":
    case "trung bình":
      return 2;
    case "low":
    case "thấp":
      return 1;
    default:
      return 2;
  }
}
