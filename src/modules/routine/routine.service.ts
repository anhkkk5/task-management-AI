import { Types } from "mongoose";
import { DailyRoutine, IDailyRoutine } from "./routine.model";
import { Team } from "../team/team.model";
import { Task } from "../task/task.model";

export interface CreateRoutineDto {
  title: string;
  description?: string;
  startTime: string; // HH:mm
  endTime: string;   // HH:mm
  daysOfWeek?: number[];
  category?: string;
  color?: string;
  allowTaskOverlap?: boolean;
  linkedTeamIds?: string[];
}

export interface UpdateRoutineDto {
  title?: string;
  description?: string;
  startTime?: string;
  endTime?: string;
  daysOfWeek?: number[];
  category?: string;
  color?: string;
  allowTaskOverlap?: boolean;
  linkedTeamIds?: string[];
  isActive?: boolean;
}

export interface ScheduleTeamTasksOptions {
  weekStartDate?: string; // YYYY-MM-DD (Thứ 2 của tuần)
  teamIds?: string[];
  taskIds?: string[];
  breakMinutes?: number;
}

const PRIORITY_WEIGHT: Record<string, number> = {
  urgent: 4,
  high: 3,
  medium: 2,
  low: 1,
};

const toObjectIdList = (ids?: string[]): Types.ObjectId[] => {
  if (!Array.isArray(ids)) return [];
  const unique = new Set<string>();
  const out: Types.ObjectId[] = [];
  for (const raw of ids) {
    const id = String(raw || "").trim();
    if (Types.ObjectId.isValid(id) && !unique.has(id)) {
      unique.add(id);
      out.push(new Types.ObjectId(id));
    }
  }
  return out;
};

const parseHHMM = (value: string, fallbackH: number, fallbackM: number) => {
  const parts = String(value || "").split(":").map(Number);
  const h = Number.isFinite(parts[0]) ? Math.max(0, Math.min(23, parts[0])) : fallbackH;
  const m = Number.isFinite(parts[1]) ? Math.max(0, Math.min(59, parts[1])) : fallbackM;
  return { h, m };
};

const formatDateKey = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

const getMondayOfWeek = (weekStartDate?: string): Date => {
  if (weekStartDate && /^\d{4}-\d{2}-\d{2}$/.test(weekStartDate)) {
    const [y, m, d] = weekStartDate.split("-").map(Number);
    const parsed = new Date(y, m - 1, d, 0, 0, 0, 0);
    const dow = parsed.getDay(); // 0=CN, 1=T2..6=T7
    const diff = dow === 0 ? -6 : 1 - dow;
    parsed.setDate(parsed.getDate() + diff);
    return parsed;
  }
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const dow = now.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  now.setDate(now.getDate() + diff);
  return now;
};

type Interval = { startMs: number; endMs: number };

const subtractBusy = (window: Interval, busyList: Interval[]): Interval[] => {
  let slices: Interval[] = [window];
  for (const busy of busyList) {
    const next: Interval[] = [];
    for (const s of slices) {
      if (busy.endMs <= s.startMs || busy.startMs >= s.endMs) {
        next.push(s);
        continue;
      }
      if (busy.startMs > s.startMs) {
        next.push({ startMs: s.startMs, endMs: busy.startMs });
      }
      if (busy.endMs < s.endMs) {
        next.push({ startMs: busy.endMs, endMs: s.endMs });
      }
    }
    slices = next;
  }
  return slices.sort((a, b) => a.startMs - b.startMs);
};

export const routineService = {
  async getRoutines(userId: string): Promise<IDailyRoutine[]> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new Error("INVALID_USER_ID");
    }
    return DailyRoutine.find({
      userId: new Types.ObjectId(userId),
      isActive: true,
    }).sort({ startTime: 1 });
  },

  async createRoutine(
    userId: string,
    dto: CreateRoutineDto
  ): Promise<IDailyRoutine> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new Error("INVALID_USER_ID");
    }
    const routine = await DailyRoutine.create({
      userId: new Types.ObjectId(userId),
      title: dto.title.trim(),
      description: dto.description?.trim(),
      startTime: dto.startTime.trim(),
      endTime: dto.endTime.trim(),
      daysOfWeek: dto.daysOfWeek || [1, 2, 3, 4, 5, 6, 7],
      category: dto.category || "personal",
      color: dto.color || "#10b981",
      allowTaskOverlap: Boolean(dto.allowTaskOverlap),
      linkedTeamIds: toObjectIdList(dto.linkedTeamIds),
      isActive: true,
    });
    return routine;
  },

  async updateRoutine(
    userId: string,
    id: string,
    dto: UpdateRoutineDto
  ): Promise<IDailyRoutine | null> {
    if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(id)) {
      throw new Error("INVALID_ID");
    }
    const updatePayload: Record<string, any> = { ...dto };
    if (dto.linkedTeamIds !== undefined) {
      updatePayload.linkedTeamIds = toObjectIdList(dto.linkedTeamIds);
    }
    const routine = await DailyRoutine.findOneAndUpdate(
      { _id: new Types.ObjectId(id), userId: new Types.ObjectId(userId) },
      { $set: updatePayload },
      { new: true }
    );
    return routine;
  },

  async deleteRoutine(userId: string, id: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(id)) {
      throw new Error("INVALID_ID");
    }
    const res = await DailyRoutine.findOneAndDelete({
      _id: new Types.ObjectId(id),
      userId: new Types.ObjectId(userId),
    });
    return !!res;
  },

  async clearAllRoutines(userId: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new Error("INVALID_USER_ID");
    }
    await DailyRoutine.deleteMany({
      userId: new Types.ObjectId(userId),
    });
    return true;
  },

  /**
   * Khởi tạo bộ 7 thói quen sinh hoạt mẫu nếu người dùng chưa có
   */
  async seedDefaultRoutines(userId: string): Promise<IDailyRoutine[]> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new Error("INVALID_USER_ID");
    }
    const userObjectId = new Types.ObjectId(userId);
    const existing = await DailyRoutine.countDocuments({ userId: userObjectId });
    if (existing > 0) {
      return DailyRoutine.find({ userId: userObjectId, isActive: true }).sort({ startTime: 1 });
    }

    const defaultRoutines = [
      {
        userId: userObjectId,
        title: "Dậy đánh răng rửa mặt & Vệ sinh cá nhân",
        description: "Bắt đầu ngày mới tỉnh táo và sảng khoái",
        startTime: "06:30",
        endTime: "07:00",
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
        category: "health",
        color: "#10b981",
        isActive: true,
      },
      {
        userId: userObjectId,
        title: "Tập thể dục sáng",
        description: "Khởi động ngày mới với bài tập nhẹ nhàng",
        startTime: "07:00",
        endTime: "07:15",
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
        category: "health",
        color: "#22c55e",
        isActive: true,
      },
      {
        userId: userObjectId,
        title: "Ăn sáng & Dọn dẹp",
        description: "Bữa sáng nạp năng lượng và sắp xếp gọn gàng",
        startTime: "07:15",
        endTime: "08:15",
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
        category: "lifestyle",
        color: "#eab308",
        isActive: true,
      },
      {
        userId: userObjectId,
        title: "Đi làm công ty",
        description: "Thời gian làm việc cố định tại cơ quan/công trường",
        startTime: "08:30",
        endTime: "18:00",
        daysOfWeek: [1, 2, 3, 4, 5], // Thứ 2 đến Thứ 6
        category: "work",
        color: "#ef4444",
        isActive: true,
      },
      {
        userId: userObjectId,
        title: "Tắm giặt & Nghỉ ngơi",
        description: "Khoảng nghỉ thư giãn buổi tối sau ngày dài",
        startTime: "19:00",
        endTime: "19:45",
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
        category: "personal",
        color: "#06b6d4",
        isActive: true,
      },
      {
        userId: userObjectId,
        title: "Nấu nướng & Ăn tối",
        description: "Bữa tối ấm cúng và hồi phục năng lượng",
        startTime: "20:00",
        endTime: "21:00",
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
        category: "lifestyle",
        color: "#f97316",
        isActive: true,
      },
      {
        userId: userObjectId,
        title: "Làm việc tại nhà & Tự học",
        description: "Khung giờ vàng rảnh rỗi tập trung cao độ mỗi tối (AI được xếp việc vào đây)",
        startTime: "21:00",
        endTime: "23:30",
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
        category: "study",
        color: "#8b5cf6",
        allowTaskOverlap: true,
        isActive: true,
      },
    ];

    await DailyRoutine.insertMany(defaultRoutines);
    return DailyRoutine.find({ userId: userObjectId, isActive: true }).sort({ startTime: 1 });
  },

  /**
   * Lấy danh sách công việc của user thuộc các nhóm đã gắn vào Routine (hoặc danh sách teamIds truyền lên để preview)
   */
  async getRoutineTeamTasks(
    userId: string,
    routineId: string,
    teamIdsOverride?: string[],
  ) {
    if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(routineId)) {
      throw new Error("INVALID_ID");
    }
    const userObjectId = new Types.ObjectId(userId);
    const routine = await DailyRoutine.findOne({
      _id: new Types.ObjectId(routineId),
      userId: userObjectId,
    });
    if (!routine) {
      throw new Error("ROUTINE_NOT_FOUND");
    }

    const targetTeamIds =
      teamIdsOverride !== undefined
        ? toObjectIdList(teamIdsOverride)
        : (routine.linkedTeamIds || []);

    if (targetTeamIds.length === 0) {
      return {
        routineId: String(routine._id),
        linkedTeamIds: (routine.linkedTeamIds || []).map((id) => String(id)),
        teams: [],
        tasks: [],
      };
    }

    const teams = await Team.find({
      _id: { $in: targetTeamIds },
      isArchived: { $ne: true },
      "members.userId": userObjectId,
    })
      .select("_id name description")
      .lean();

    const validTeamIds = teams.map((t) => t._id);
    if (validTeamIds.length === 0) {
      return {
        routineId: String(routine._id),
        linkedTeamIds: (routine.linkedTeamIds || []).map((id) => String(id)),
        teams: [],
        tasks: [],
      };
    }

    const teamNameMap = new Map<string, string>(
      teams.map((t) => [String(t._id), t.name]),
    );

    const now = new Date();
    const tasks = await Task.find({
      isArchived: { $ne: true },
      status: { $nin: ["completed", "cancelled"] },
      "teamAssignment.teamId": { $in: validTeamIds },
      $or: [
        { "teamAssignment.assigneeId": userObjectId },
        { userId: userObjectId },
      ],
    })
      .select(
        "_id title description status priority deadline startAt estimatedDuration scheduledTime teamAssignment",
      )
      .sort({ deadline: 1, createdAt: -1 })
      .lean();

    let overdueCount = 0;
    const validTasks = tasks.filter((t: any) => {
      if (t.deadline && new Date(t.deadline).getTime() < now.getTime()) {
        overdueCount += 1;
        return false;
      }
      return true;
    });

    const formatted = validTasks.map((t: any) => {
      const teamIdStr = t.teamAssignment?.teamId
        ? String(t.teamAssignment.teamId)
        : "";
      return {
        id: String(t._id),
        title: t.title,
        description: t.description,
        status: t.status,
        priority: t.priority || "medium",
        deadline: t.deadline ? new Date(t.deadline).toISOString() : null,
        estimatedDuration: t.estimatedDuration || 60,
        teamId: teamIdStr,
        teamName: teamNameMap.get(teamIdStr) || "Nhóm",
        scheduledTime:
          t.scheduledTime?.start && t.scheduledTime?.end
            ? {
                start: new Date(t.scheduledTime.start).toISOString(),
                end: new Date(t.scheduledTime.end).toISOString(),
                reason: t.scheduledTime.reason,
              }
            : null,
      };
    });

    return {
      routineId: String(routine._id),
      linkedTeamIds: (routine.linkedTeamIds || []).map((id) => String(id)),
      teams: teams.map((t) => ({ id: String(t._id), name: t.name })),
      tasks: formatted,
      overdueCount,
    };
  },

  /**
   * Weekly Sprint Load Balancing:
   * Xếp đều công việc nhóm của user vào khung giờ của Routine (vd: "đi làm" 08:30 - 17:00) trong tuần,
   * ưu tiên Deadline gần nhất (EDF) -> Priority -> rải đều tải giữa các ngày trong tuần.
   */
  async scheduleTeamTasksInRoutine(
    userId: string,
    routineId: string,
    options: ScheduleTeamTasksOptions = {},
  ) {
    if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(routineId)) {
      throw new Error("INVALID_ID");
    }
    const userObjectId = new Types.ObjectId(userId);
    const routine = await DailyRoutine.findOne({
      _id: new Types.ObjectId(routineId),
      userId: userObjectId,
    });
    if (!routine) {
      throw new Error("ROUTINE_NOT_FOUND");
    }

    // Nếu người dùng truyền teamIds mới thì lưu luôn vào Routine
    if (Array.isArray(options.teamIds)) {
      routine.linkedTeamIds = toObjectIdList(options.teamIds);
      await routine.save();
    }

    const linkedTeamIds = routine.linkedTeamIds || [];
    if (linkedTeamIds.length === 0) {
      throw new Error("NO_LINKED_TEAMS");
    }

    const teams = await Team.find({
      _id: { $in: linkedTeamIds },
      isArchived: { $ne: true },
      "members.userId": userObjectId,
    })
      .select("_id name")
      .lean();
    const validTeamIds = teams.map((t) => t._id);
    if (validTeamIds.length === 0) {
      throw new Error("NO_LINKED_TEAMS");
    }
    const teamNameMap = new Map<string, string>(
      teams.map((t) => [String(t._id), t.name]),
    );

    const taskFilter: Record<string, any> = {
      isArchived: { $ne: true },
      status: { $nin: ["completed", "cancelled"] },
      "teamAssignment.teamId": { $in: validTeamIds },
      $or: [
        { "teamAssignment.assigneeId": userObjectId },
        { userId: userObjectId },
      ],
    };
    const requestedTaskIds = toObjectIdList(options.taskIds);
    if (requestedTaskIds.length > 0) {
      taskFilter._id = { $in: requestedTaskIds };
    }

    const now = new Date();
    const nowMs = now.getTime();
    const rawCandidateTasks = await Task.find(taskFilter).lean();
    // Không tự động xếp các công việc đã quá hạn
    const candidateTasks = rawCandidateTasks.filter(
      (t: any) => !t.deadline || new Date(t.deadline).getTime() >= nowMs,
    );
    if (candidateTasks.length === 0) {
      return {
        scheduled: [],
        unscheduled: [],
        daySummary: [],
        message: "Không có công việc nhóm còn hạn nào cần sắp xếp trong tuần này.",
      };
    }

    const monday = getMondayOfWeek(options.weekStartDate);
    const weekEnd = new Date(monday);
    weekEnd.setDate(monday.getDate() + 7);

    const { h: startH, m: startM } = parseHHMM(routine.startTime, 8, 30);
    const { h: endH, m: endM } = parseHHMM(routine.endTime, 17, 0);
    const breakMs = Math.max(0, Math.min(60, Number(options.breakMinutes ?? 15))) * 60_000;
    const allowedDays =
      Array.isArray(routine.daysOfWeek) && routine.daysOfWeek.length > 0
        ? routine.daysOfWeek
        : [1, 2, 3, 4, 5];
    const excludedSet = new Set(routine.excludedDates || []);

    // Lấy các task ĐÃ có lịch trong tuần (không thuộc tập sắp xếp lại) để tránh trùng giờ
    const candidateIdSet = new Set(candidateTasks.map((t: any) => String(t._id)));
    const existingScheduledTasks = await Task.find({
      userId: userObjectId,
      isArchived: { $ne: true },
      status: { $ne: "cancelled" },
      "scheduledTime.start": { $lt: weekEnd },
      "scheduledTime.end": { $gt: monday },
    })
      .select("_id scheduledTime")
      .lean();

    type DayBucket = {
      dateKey: string;
      dayStartMs: number;
      dayEndMs: number;
      busy: Interval[];
      assignedMinutes: number;
      taskCount: number;
    };

    const dayBuckets: DayBucket[] = [];
    for (let offset = 0; offset < 7; offset++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + offset);
      const dow = d.getDay() === 0 ? 7 : d.getDay(); // 1=T2..7=CN
      const dateKey = formatDateKey(d);
      if (!allowedDays.includes(dow) || excludedSet.has(dateKey)) continue;

      const winStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), startH, startM, 0, 0);
      const winEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), endH, endM, 0, 0);
      if (winEnd.getTime() <= winStart.getTime()) continue;
      // Bỏ qua các ngày/khung giờ đã trôi qua trong quá khứ
      if (winEnd.getTime() <= nowMs) continue;

      const roundedNowMs = Math.ceil(nowMs / (15 * 60_000)) * (15 * 60_000);
      const effectiveStartMs = Math.max(winStart.getTime(), roundedNowMs);
      if (winEnd.getTime() - effectiveStartMs < 30 * 60_000) continue;

      const busy: Interval[] = [];
      for (const et of existingScheduledTasks as any[]) {
        if (candidateIdSet.has(String(et._id))) continue;
        const s = new Date(et.scheduledTime.start).getTime();
        const e = new Date(et.scheduledTime.end).getTime();
        if (e > effectiveStartMs && s < winEnd.getTime()) {
          busy.push({ startMs: s, endMs: e });
        }
      }

      dayBuckets.push({
        dateKey,
        dayStartMs: effectiveStartMs,
        dayEndMs: winEnd.getTime(),
        busy,
        assignedMinutes: 0,
        taskCount: 0,
      });
    }

    if (dayBuckets.length === 0) {
      return {
        scheduled: [],
        unscheduled: candidateTasks.map((t: any) => ({
          id: String(t._id),
          title: t.title,
          reason: "Không có ngày làm việc phù hợp trong tuần này",
        })),
        daySummary: [],
        message: "Không có khung giờ phù hợp trong tuần này.",
      };
    }

    // Sắp xếp theo EDF (Deadline gần nhất) -> Priority -> Duration dài trước
    const sortedTasks = [...candidateTasks].sort((a: any, b: any) => {
      const aDl = a.deadline ? new Date(a.deadline).getTime() : Number.MAX_SAFE_INTEGER;
      const bDl = b.deadline ? new Date(b.deadline).getTime() : Number.MAX_SAFE_INTEGER;
      if (aDl !== bDl) return aDl - bDl;
      const aP = PRIORITY_WEIGHT[a.priority || "medium"] || 2;
      const bP = PRIORITY_WEIGHT[b.priority || "medium"] || 2;
      if (aP !== bP) return bP - aP;
      return (b.estimatedDuration || 60) - (a.estimatedDuration || 60);
    });

    const scheduled: Array<{
      id: string;
      title: string;
      teamName: string;
      date: string;
      start: string;
      end: string;
      durationMinutes: number;
    }> = [];
    const unscheduled: Array<{ id: string; title: string; reason: string }> = [];

    for (const task of sortedTasks as any[]) {
      const durationMin = Math.min(
        Math.max(Number(task.estimatedDuration) || 60, 30),
        240,
      );
      const durationMs = durationMin * 60_000;
      const deadlineMs = task.deadline
        ? new Date(task.deadline).getTime()
        : Number.MAX_SAFE_INTEGER;

      const findPlacement = (respectDeadline: boolean) => {
        const candidates: Array<{ bucket: DayBucket; startMs: number; endMs: number }> = [];
        for (const bucket of dayBuckets) {
          const freeSlices = subtractBusy(
            { startMs: bucket.dayStartMs, endMs: bucket.dayEndMs },
            bucket.busy,
          );
          for (const slice of freeSlices) {
            const slotStart = slice.startMs;
            const slotEnd = slotStart + durationMs;
            if (slotEnd <= slice.endMs) {
              if (!respectDeadline || slotEnd <= deadlineMs) {
                candidates.push({ bucket, startMs: slotStart, endMs: slotEnd });
                break;
              }
            }
          }
        }
        if (candidates.length === 0) return null;
        // Weekly Sprint Load Balancing: chọn ngày ít tải nhất trong tuần
        candidates.sort((a, b) => {
          if (a.bucket.assignedMinutes !== b.bucket.assignedMinutes) {
            return a.bucket.assignedMinutes - b.bucket.assignedMinutes;
          }
          return a.bucket.dayStartMs - b.bucket.dayStartMs;
        });
        return candidates[0];
      };

      const placement = findPlacement(true) || findPlacement(false);
      if (!placement) {
        unscheduled.push({
          id: String(task._id),
          title: task.title,
          reason: "Khung giờ làm việc trong tuần đã đầy",
        });
        continue;
      }

      const startDate = new Date(placement.startMs);
      const endDate = new Date(placement.endMs);
      const teamIdStr = task.teamAssignment?.teamId
        ? String(task.teamAssignment.teamId)
        : "";
      const teamName = teamNameMap.get(teamIdStr) || "Nhóm";

      await Task.updateOne(
        { _id: task._id },
        {
          $set: {
            scheduledTime: {
              start: startDate,
              end: endDate,
              aiPlanned: false,
              reason: `Sprint tuần · ${routine.title} (${teamName})`,
            },
            status: task.status === "todo" ? "scheduled" : task.status,
          },
        },
      );

      // Đánh dấu slot + khoảng nghỉ vào busy của ngày đó
      placement.bucket.busy.push({
        startMs: placement.startMs,
        endMs: Math.min(placement.bucket.dayEndMs, placement.endMs + breakMs),
      });
      placement.bucket.assignedMinutes += durationMin;
      placement.bucket.taskCount += 1;

      scheduled.push({
        id: String(task._id),
        title: task.title,
        teamName,
        date: placement.bucket.dateKey,
        start: startDate.toISOString(),
        end: endDate.toISOString(),
        durationMinutes: durationMin,
      });
    }

    const daySummary = dayBuckets.map((b) => ({
      date: b.dateKey,
      taskCount: b.taskCount,
      assignedMinutes: b.assignedMinutes,
    }));

    return {
      scheduled,
      unscheduled,
      daySummary,
      message: `Đã phân bổ đều ${scheduled.length}/${sortedTasks.length} công việc nhóm vào khung giờ "${routine.title}" trong tuần.`,
    };
  },
};
