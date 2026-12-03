import { Types } from "mongoose";
import { aiProvider } from "../ai/ai.provider";
import { taskRepository } from "../task/task.repository";
import { aiScheduleRepository } from "../ai-schedule/ai-schedule.repository";
import { freeTimeService } from "../free-time/free-time.service";
import { DailyRoutine } from "../routine/routine.model";
import { extractJson } from "../ai/ai-utils";
import { Team } from "../team/team.model";
import {
  intervalScheduler,
  slotFinder,
  productivityScorer,
  TimeInterval,
} from "./index";
import {
  EstimationMethod,
  SchedulePlanInput,
  SchedulePlanResult,
  ScheduleWarning,
  TaskEstimationMeta,
  clamp,
  formatTimeRange,
  getDayOfWeek,
  getTaskStartDateStr,
  priorityWeight,
  roundToNearest5,
  toLocalDateStr,
} from "./hybrid-schedule.types";
import { ensureTaskPlanningInputsWithMeta } from "./hybrid-schedule.estimator";
import {
  buildOutsideAvailabilityBusySlots,
  buildTaskSlotConstraintsForDate,
  findOptimalSlotWithFallback,
} from "./hybrid-schedule.slots";

export type {
  EstimationMethod,
  TaskEstimationMeta,
  SchedulePlanInput,
  SchedulePlanResult,
  ScheduleWarning,
};

export const hybridScheduleService = {
  estimateTaskPlanningInputs: async (
    userId: string,
    task: any,
    plannerStartDate: Date = new Date(),
  ): Promise<TaskEstimationMeta | null> => {
    if (!task) return null;
    return ensureTaskPlanningInputsWithMeta(task, plannerStartDate, userId);
  },

  explainTaskEstimation: async (
    userId: string,
    task: any,
    plannerStartDate: Date = new Date(),
  ): Promise<{
    taskId: string;
    title: string;
    method: EstimationMethod;
    confidence: number;
    estimatedFields: string[];
    difficulty?: "easy" | "medium" | "hard";
    factors: {
      baseEstimate?: number;
      priorityMultiplier?: number;
      keywordMultiplier?: number;
      aiMultiplier?: number;
      levelMultiplier?: number;
      historyMultiplier?: number;
    };
    result: {
      estimatedDuration: number;
      dailyTargetDuration: number;
      dailyTargetMin: number;
    };
  } | null> => {
    if (!task) return null;

    const sourceTask: any =
      typeof task?.toObject === "function" ? task.toObject() : task;

    const clone: any = {
      ...sourceTask,
      teamAssignment: sourceTask?.teamAssignment
        ? { ...sourceTask.teamAssignment }
        : undefined,
    };

    const taskIdForFallback = String(
      clone?._id ?? sourceTask?._id ?? sourceTask?.id ?? "",
    );
    const titleForFallback = String(clone?.title ?? sourceTask?.title ?? "");

    const meta = await ensureTaskPlanningInputsWithMeta(
      clone,
      plannerStartDate,
      userId,
    );

    const outputMeta: TaskEstimationMeta = meta ?? {
      taskId: taskIdForFallback,
      method: "user",
      confidence: 1,
      estimatedFields: [],
      aiDifficulty: undefined,
      aiMultiplier: undefined,
      factors: {
        baseEstimate: undefined,
        priorityMultiplier: undefined,
        keywordMultiplier: undefined,
        levelMultiplier: undefined,
        historyMultiplier: undefined,
      },
      finalDuration: Number(clone.estimatedDuration ?? 0),
      finalDailyTarget: Number(clone.dailyTargetDuration ?? 0),
      finalDailyMin: Number(clone.dailyTargetMin ?? 0),
    };

    return {
      taskId: outputMeta.taskId,
      title: titleForFallback,
      method: outputMeta.method,
      confidence: outputMeta.confidence,
      estimatedFields: outputMeta.estimatedFields,
      difficulty: outputMeta.aiDifficulty,
      factors: {
        baseEstimate: outputMeta.factors?.baseEstimate,
        priorityMultiplier: outputMeta.factors?.priorityMultiplier,
        keywordMultiplier: outputMeta.factors?.keywordMultiplier,
        aiMultiplier: outputMeta.aiMultiplier,
        levelMultiplier: outputMeta.factors?.levelMultiplier,
        historyMultiplier: outputMeta.factors?.historyMultiplier,
      },
      result: {
        estimatedDuration: outputMeta.finalDuration,
        dailyTargetDuration: outputMeta.finalDailyTarget,
        dailyTargetMin: outputMeta.finalDailyMin,
      },
    };
  },

  /**
   * Main: Tạo schedule kết hợp AI + Algorithms + Routine ↔ Multi-Team Work Block
   * - Estimator: Ước lượng thời lượng Hybrid (User / Heuristic + AI + History)
   * - AI: Phân tích high-level difficulty, priority, suggested order
   * - Slot Engine: Phân luồng tự động task nhóm → Routine gắn linkedTeamIds,
   *                task cá nhân → FreeTime ngoài giờ làm
   */
  schedulePlan: async (
    userId: string,
    input: SchedulePlanInput,
  ): Promise<SchedulePlanResult> => {
    if (!Types.ObjectId.isValid(userId)) {
      throw new Error("USER_ID_INVALID");
    }
    const userObjectId = new Types.ObjectId(userId);

    // 1. Fetch tasks
    const tasks: any[] = [];
    for (const taskId of input.taskIds) {
      if (!Types.ObjectId.isValid(taskId)) continue;
      const task = await taskRepository.findByIdForUser({
        taskId,
        userId: userObjectId,
      });
      if (task) tasks.push(task);
    }
    if (tasks.length === 0) {
      throw new Error("NO_VALID_TASKS");
    }

    // 1.5 Preprocess planning inputs cho tasks thiếu dữ liệu
    const estimationMetaMap = new Map<string, TaskEstimationMeta>();
    for (const task of tasks) {
      const meta = await ensureTaskPlanningInputsWithMeta(
        task,
        input.startDate,
        userId,
      );
      if (meta) {
        estimationMetaMap.set(meta.taskId, meta);
      }
    }

    // Query teams để xác định quyền lãnh đạo cho cảnh báo gia hạn
    const teamIds = tasks
      .filter(
        (t) =>
          t.teamAssignment?.teamId &&
          Types.ObjectId.isValid(t.teamAssignment.teamId),
      )
      .map((t) => new Types.ObjectId(t.teamAssignment.teamId));

    const teamMap = new Map<string, any>();
    if (teamIds.length > 0) {
      const teams = await Team.find({ _id: { $in: teamIds } });
      teams.forEach((tm) => teamMap.set(String(tm._id), tm));
    }

    const checkIsTeamLeader = (task: any): boolean => {
      if (!task.teamAssignment?.teamId) return false;
      const team = teamMap.get(String(task.teamAssignment.teamId));
      const currentUserIdStr = String(userObjectId);
      if (String(task.teamAssignment.assignedBy || "") === currentUserIdStr) {
        return true;
      }
      if (!team) return false;
      if (String(team.ownerId) === currentUserIdStr) return true;
      return (team.members || []).some(
        (m: any) =>
          String(m.userId) === currentUserIdStr &&
          ["owner", "admin", "student_leader", "lecturer_leader"].includes(
            m.role,
          ),
      );
    };

    // 2. Deadline feasibility validation
    const plannerStartDateOnly = new Date(
      `${toLocalDateStr(new Date(input.startDate))}T00:00:00`,
    );
    const warnings: ScheduleWarning[] = [];

    for (const task of tasks) {
      if (!task.deadline) continue;

      const deadlineDateOnly = new Date(
        `${toLocalDateStr(new Date(task.deadline))}T00:00:00`,
      );
      const taskStartStr = getTaskStartDateStr(task);
      const taskStartDateOnly = taskStartStr
        ? new Date(`${taskStartStr}T00:00:00`)
        : plannerStartDateOnly;
      const schedulableStartDateOnly =
        taskStartDateOnly > plannerStartDateOnly
          ? taskStartDateOnly
          : plannerStartDateOnly;

      const daysLeft = Math.max(
        1,
        Math.ceil(
          (deadlineDateOnly.getTime() - schedulableStartDateOnly.getTime()) /
            (1000 * 60 * 60 * 24),
        ) + 1,
      );
      const requiredMinutes = task.estimatedDuration ?? 0;

      if (task.teamAssignment && requiredMinutes > 0) {
        const requiredPerDay = Math.ceil(requiredMinutes / daysLeft);
        const enforcedDailyTarget = clamp(
          roundToNearest5(requiredPerDay),
          60,
          480,
        );
        const currentDailyTarget = Number(task.dailyTargetDuration ?? 0);
        if (
          currentDailyTarget <= 0 ||
          currentDailyTarget < enforcedDailyTarget
        ) {
          task.dailyTargetDuration = enforcedDailyTarget;
          task.dailyTargetMin = Math.max(
            30,
            roundToNearest5(enforcedDailyTarget * 0.7),
          );

          const taskId = String(task._id);
          const meta = estimationMetaMap.get(taskId);
          if (meta) {
            if (!meta.estimatedFields.includes("dailyTargetDuration")) {
              meta.estimatedFields.push("dailyTargetDuration");
            }
            if (!meta.estimatedFields.includes("dailyTargetMin")) {
              meta.estimatedFields.push("dailyTargetMin");
            }
            meta.finalDailyTarget = task.dailyTargetDuration;
            meta.finalDailyMin = task.dailyTargetMin;
            meta.method = meta.method === "user" ? "default" : meta.method;
            meta.confidence = Math.max(0.65, meta.confidence);
            estimationMetaMap.set(taskId, meta);
          }
        }
      }

      const dailyTargetMax = task.dailyTargetDuration ?? 120;
      const potentialDailyMax = Math.max(
        dailyTargetMax,
        task.teamAssignment ? 480 : 360,
      );
      const maxPossibleMinutes = daysLeft * potentialDailyMax;

      if (requiredMinutes > maxPossibleMinutes) {
        const shortfallMinutes = requiredMinutes - maxPossibleMinutes;
        const shortfallHours = parseFloat((shortfallMinutes / 60).toFixed(1));
        const maxHours = parseFloat((maxPossibleMinutes / 60).toFixed(1));
        const requiredHours = parseFloat((requiredMinutes / 60).toFixed(1));

        const isTeam = !!task.teamAssignment?.teamId;
        const isLeader = isTeam ? checkIsTeamLeader(task) : false;
        const actionAdvice = isTeam
          ? isLeader
            ? "Bạn là Trưởng nhóm (Leader/Owner), bạn có thể chỉnh sửa và gia hạn deadline cho công việc nhóm này."
            : "Đây là công việc nhóm, thời gian deadline không đủ hoặc đã quá hạn. Vui lòng yêu cầu Chủ team (Trưởng nhóm) gia hạn deadline."
          : "Đây là công việc cá nhân, bạn có thể tự chỉnh sửa hoặc gia hạn deadline trực tiếp.";

        warnings.push({
          taskId: String(task._id),
          title: task.title,
          feasible: false,
          daysLeft,
          maxPossibleHours: maxHours,
          requiredHours,
          shortfallHours,
          message: `Không đủ thời gian: cần ${requiredHours}h nhưng chỉ còn ${daysLeft} ngày × ${dailyTargetMax / 60}h/ngày = ${maxHours}h (thiếu ${shortfallHours}h). ${actionAdvice}`,
        });
      }
    }

    // 3. Build hourly productivity scores từ lịch sử hoàn thành
    const allUserTasks = await taskRepository.listByUser({
      userId: userObjectId,
      page: 1,
      limit: 1000,
    });
    const completedTasksHistory: {
      hour: number;
      completed: boolean;
      duration: number;
    }[] = [];

    allUserTasks.items.forEach((task: any) => {
      if (task.scheduledTime?.start && task.scheduledTime?.end) {
        completedTasksHistory.push({
          hour: new Date(task.scheduledTime.start).getHours(),
          completed: task.status === "completed" || task.status === "done",
          duration: task.estimatedDuration || 60,
        });
      }
    });
    const productivityScores = productivityScorer.calculateHourlyScores(
      completedTasksHistory,
      30,
    );

    const dateOnlyStr = (d?: Date): string | null =>
      d ? toLocalDateStr(new Date(d)) : null;

    // 4. AI high-level analysis (suggested order + difficulty)
    const taskDataForAI = tasks.map((t) => ({
      id: String(t._id),
      title: t.title,
      description: t.description || "",
      priority: t.priority,
      deadline: t.deadline ? t.deadline.toISOString().split("T")[0] : null,
      estimatedDuration: t.estimatedDuration || 120,
    }));

    const aiPrompt = `Phân tích các công việc sau và trả về JSON:

Tasks:
${JSON.stringify(taskDataForAI, null, 2)}

Yêu cầu:
1. suggestedOrder: Sắp xếp taskId theo thứ tự ưu tiên (deadline gần, priority cao trước)
2. difficultyAnalysis: Mỗi task đánh giá easy/medium/hard
3. personalizationNote: Lời khuyên ngắn gọn cho user

Format JSON:
{
  "suggestedOrder": ["taskId1", "taskId2"],
  "difficultyAnalysis": {
    "taskId1": "hard",
    "taskId2": "medium"
  },
  "personalizationNote": "string"
}`;

    let aiAnalysis: any;
    try {
      const aiResult = await aiProvider.chat({
        messages: [
          {
            role: "system",
            content:
              "You are a task analysis assistant. Reply in Vietnamese. Output valid JSON only.",
          },
          { role: "user", content: aiPrompt },
        ],
        temperature: 0.3,
        maxTokens: 2000,
      });
      aiAnalysis = JSON.parse(extractJson(aiResult.content || "{}"));
    } catch {
      aiAnalysis = {
        suggestedOrder: taskDataForAI.map((t) => t.id),
        difficultyAnalysis: {},
        personalizationNote: "Lịch trình được tạo tự động",
      };
    }

    // 5. Chuẩn bị khung ngày & lịch bận hiện có (scheduled tasks + active AI schedules)
    const startDate = new Date(input.startDate);
    const endDate = new Date(startDate);
    endDate.setDate(endDate.getDate() + 7);
    for (const t of tasks) {
      if (t.deadline) {
        const d = new Date(t.deadline);
        if (d > endDate) endDate.setTime(d.getTime());
      }
    }
    const hardEndDate = new Date(endDate);

    const excludeTaskIds = input.taskIds.filter((id) =>
      Types.ObjectId.isValid(id),
    );
    const excludeSet = new Set(
      excludeTaskIds.map((id) => String(new Types.ObjectId(id))),
    );

    const [scheduledTasks, activeSchedules, userRoutines] = await Promise.all([
      taskRepository.getScheduledTasks({
        userId: userObjectId,
        startDate,
        endDate: hardEndDate,
        excludeTaskIds,
      }),
      aiScheduleRepository.findAllActiveByUserId(userId),
      DailyRoutine.find({ userId: userObjectId, isActive: true }),
    ]);

    // scheduledBusySlotsByDate CHỈ chứa lịch công việc cụ thể (không chứa Routine)
    // để mỗi task (cá nhân vs nhóm gắn linkedTeamIds) được áp luật Routine riêng biệt
    const scheduledBusySlotsByDate = new Map<string, TimeInterval[]>();
    const addScheduledBusy = (dateStr: string, slot: TimeInterval) => {
      const list = scheduledBusySlotsByDate.get(dateStr) || [];
      list.push(slot);
      scheduledBusySlotsByDate.set(dateStr, list);
    };

    for (const scheduledTask of scheduledTasks) {
      if (
        scheduledTask.scheduledTime?.start &&
        scheduledTask.scheduledTime?.end
      ) {
        const s = new Date(scheduledTask.scheduledTime.start);
        const e = new Date(scheduledTask.scheduledTime.end);
        addScheduledBusy(toLocalDateStr(s), {
          start: s,
          end: e,
          taskId: String(scheduledTask._id),
        });
      }
    }

    for (const s of activeSchedules) {
      const days: any[] = Array.isArray((s as any).schedule)
        ? (s as any).schedule
        : [];
      for (const day of days) {
        const dayDate = String(day?.date ?? "").trim();
        if (!dayDate) continue;
        for (const session of Array.isArray(day?.tasks) ? day.tasks : []) {
          const taskId = String(session?.taskId ?? "").trim();
          if (!taskId || excludeSet.has(taskId)) continue;
          if (String(session?.status ?? "") === "skipped") continue;

          const timeMatch = String(session?.suggestedTime ?? "").match(
            /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/,
          );
          if (!timeMatch) continue;
          const [, sh, sm, eh, em] = timeMatch;
          const sessionDate = new Date(`${dayDate}T00:00:00`);
          if (Number.isNaN(sessionDate.getTime())) continue;

          const start = new Date(sessionDate);
          start.setHours(parseInt(sh, 10), parseInt(sm, 10), 0, 0);
          const end = new Date(sessionDate);
          end.setHours(parseInt(eh, 10), parseInt(em, 10), 0, 0);
          if (end.getTime() <= start.getTime()) continue;

          addScheduledBusy(dayDate, { start, end, taskId });
        }
      }
    }

    const schedule: SchedulePlanResult["schedule"] = [];
    const stats = {
      aiConflictsDetected: 0,
      autoRescheduled: 0,
      productivityOptimized: 0,
    };

    const strategy = input.schedulingStrategy || "balanced";
    const distribution = input.distributionPattern || "adaptive";
    const now = new Date();
    let currentDate = new Date(startDate);
    let sessionCounter = 0;

    const dailyScheduledMinutesByTask = new Map<string, Map<string, number>>();
    const remainingMinutesByTaskId = new Map<string, number>();
    tasks.forEach((t: any) => {
      remainingMinutesByTaskId.set(
        String(t._id),
        Math.max(0, Number(t.estimatedDuration ?? 0)),
      );
    });

    const existingScheduledTasks = allUserTasks.items.filter(
      (task: any) => task.scheduledTime?.start && task.scheduledTime?.end,
    );
    existingScheduledTasks.forEach((task: any) => {
      const dateStr = toLocalDateStr(new Date(task.scheduledTime.start));
      const duration = task.estimatedDuration || 60;
      const taskId = String(task._id);
      const perTask = dailyScheduledMinutesByTask.get(dateStr) || new Map();
      perTask.set(taskId, (perTask.get(taskId) || 0) + duration);
      dailyScheduledMinutesByTask.set(dateStr, perTask);

      if (!excludeSet.has(taskId) && remainingMinutesByTaskId.has(taskId)) {
        remainingMinutesByTaskId.set(
          taskId,
          Math.max(0, (remainingMinutesByTaskId.get(taskId) || 0) - duration),
        );
      }

      if (!excludeSet.has(taskId)) {
        addScheduledBusy(dateStr, {
          start: new Date(task.scheduledTime.start),
          end: new Date(task.scheduledTime.end),
          taskId,
        });
      }
    });

    // 6. Vòng lặp lập lịch theo từng ngày
    while (currentDate <= hardEndDate) {
      const dateStr = toLocalDateStr(currentDate);
      const daySchedule: SchedulePlanResult["schedule"][number] = {
        day: getDayOfWeek(dateStr),
        date: dateStr,
        tasks: [],
      };

      const dayScheduledBusySlots = [
        ...(scheduledBusySlotsByDate.get(dateStr) || []),
      ];
      const availableSlots = await freeTimeService.getAvailableSlotsForDate(
        userId,
        new Date(currentDate),
      );
      const outsideAvailabilityBusySlots = buildOutsideAvailabilityBusySlots(
        new Date(currentDate),
        availableSlots,
      );
      const dynamicWorkHours = { start: 0, end: 24 };

      const baseOrder = (
        Array.isArray(aiAnalysis.suggestedOrder)
          ? aiAnalysis.suggestedOrder
          : []
      ) as string[];
      const fallbackOrder = tasks.map((t) => String(t._id));
      const merged = [...baseOrder, ...fallbackOrder].filter(
        (id, idx, arr) => arr.indexOf(id) === idx,
      );
      const sortedTaskIds = merged.sort((a, b) => {
        const ta: any = tasks.find((t) => String(t._id) === a);
        const tb: any = tasks.find((t) => String(t._id) === b);

        const da = dateOnlyStr(ta?.deadline);
        const db = dateOnlyStr(tb?.deadline);
        if (da && db && da !== db) return da < db ? -1 : 1;
        if (da && !db) return -1;
        if (!da && db) return 1;

        const pa = priorityWeight(ta?.priority);
        const pb = priorityWeight(tb?.priority);
        return pb - pa;
      });

      const computeAdaptiveDailyTarget = (
        task: any,
      ): { max: number; min: number } => {
        const baseMax = task.dailyTargetDuration ?? 180;
        const baseMin = task.dailyTargetMin ?? 60;
        const remaining = remainingMinutesByTaskId.get(String(task._id)) || 0;
        if (remaining <= 0) return { max: 0, min: 0 };

        const meta = estimationMetaMap.get(String(task._id));
        const isTeamTask = !!task.teamAssignment?.teamId;
        const dailyTargetIsUserDefined =
          !isTeamTask &&
          Number(task.dailyTargetDuration) > 0 &&
          !(meta?.estimatedFields ?? []).includes("dailyTargetDuration");
        if (dailyTargetIsUserDefined) {
          return { max: baseMax, min: baseMin };
        }

        const deadlineStr = task.deadline
          ? toLocalDateStr(new Date(task.deadline))
          : null;
        const remainingDaysToDeadline = deadlineStr
          ? Math.max(
              1,
              Math.ceil(
                (new Date(deadlineStr).getTime() -
                  new Date(dateStr).getTime()) /
                  (1000 * 60 * 60 * 24),
              ) + 1,
            )
          : 7;

        const absoluteMax = isTeamTask ? 480 : 360;
        const teamMinDaily = isTeamTask ? 120 : 0;

        if (distribution === "adaptive") {
          const demandPerDay = remaining / remainingDaysToDeadline;
          const pressureRatio = demandPerDay / Math.max(1, baseMax);
          const catchUpBoost = pressureRatio > 1 ? pressureRatio : 1;
          const adaptiveTarget = demandPerDay * 1.25 * catchUpBoost;
          const adaptiveMax = clamp(
            roundToNearest5(Math.max(adaptiveTarget, baseMax, teamMinDaily)),
            Math.max(30, Math.min(baseMin, teamMinDaily || baseMin)),
            absoluteMax,
          );
          const adaptiveMin = clamp(
            roundToNearest5(
              Math.max(
                demandPerDay * (isTeamTask ? 0.75 : 0.65),
                isTeamTask ? 60 : 30,
              ),
            ),
            isTeamTask ? 60 : 30,
            adaptiveMax,
          );
          return { max: adaptiveMax, min: adaptiveMin };
        }

        if (distribution === "front-load") {
          const dayIndex = Math.ceil(
            (new Date(dateStr).getTime() -
              new Date(toLocalDateStr(startDate)).getTime()) /
              (1000 * 60 * 60 * 24),
          );
          const totalDays = remainingDaysToDeadline + dayIndex;
          const progressRatio = totalDays > 0 ? dayIndex / totalDays : 0;
          const frontLoadMultiplier = 1.5 - progressRatio;
          const adjustedMax = clamp(
            roundToNearest5(
              Math.max(baseMax * frontLoadMultiplier, teamMinDaily, baseMax),
            ),
            isTeamTask ? 60 : 30,
            absoluteMax,
          );
          const adjustedMin = clamp(
            roundToNearest5(Math.max(baseMin, isTeamTask ? 60 : 30)),
            isTeamTask ? 60 : 30,
            adjustedMax,
          );
          return { max: adjustedMax, min: adjustedMin };
        }

        const evenMax = clamp(
          roundToNearest5(Math.max(baseMax, teamMinDaily)),
          isTeamTask ? 60 : 30,
          absoluteMax,
        );
        const evenMin = clamp(
          roundToNearest5(Math.max(baseMin, isTeamTask ? 60 : 30)),
          isTeamTask ? 60 : 30,
          evenMax,
        );
        return { max: evenMax, min: evenMin };
      };

      const scheduleTaskChunksForDay = async (
        task: any,
        mode: "reachMin" | "fillMax" | "fillAvailable",
      ): Promise<void> => {
        const remainingForTask =
          remainingMinutesByTaskId.get(String(task._id)) || 0;
        if (remainingForTask <= 0) return;

        const taskStartDateStr = getTaskStartDateStr(task);
        if (taskStartDateStr && dateStr < taskStartDateStr) return;

        if (
          task.deadline &&
          dateStr > toLocalDateStr(new Date(task.deadline))
        ) {
          return;
        }

        const { max: dailyTargetMax, min: dailyTargetMin } =
          computeAdaptiveDailyTarget(task);

        const difficulty =
          aiAnalysis.difficultyAnalysis?.[String(task._id)] ||
          aiAnalysis.difficultyAnalysis?.[String(task.id)] ||
          "medium";
        const preferredTimeOfDay =
          difficulty === "hard" ? "morning" : undefined;
        const stepMinutes = 15;
        const minChunkMinutes = 15;

        while (true) {
          const remainingForTaskNow =
            remainingMinutesByTaskId.get(String(task._id)) || 0;
          if (remainingForTaskNow <= 0) break;

          const mapForDay =
            dailyScheduledMinutesByTask.get(dateStr) ||
            new Map<string, number>();
          const scheduledToday = mapForDay.get(String(task._id)) || 0;

          const metaForCap = estimationMetaMap.get(String(task._id));
          const userDefinedCap =
            !task.teamAssignment?.teamId &&
            Number(task.dailyTargetDuration) > 0 &&
            !(metaForCap?.estimatedFields ?? []).includes(
              "dailyTargetDuration",
            );

          const hardDailyCap = userDefinedCap
            ? dailyTargetMax
            : Math.max(dailyTargetMax, task.teamAssignment ? 480 : 360);
          const effectiveDailyMax =
            mode === "fillAvailable" ? hardDailyCap : dailyTargetMax;

          if (mode === "reachMin" && scheduledToday >= dailyTargetMin) break;
          if (
            (mode === "fillMax" || mode === "fillAvailable") &&
            scheduledToday >= effectiveDailyMax
          ) {
            break;
          }

          const remainingToMaxToday = Math.max(
            0,
            effectiveDailyMax - scheduledToday,
          );
          if (remainingToMaxToday <= 0) break;

          const remainingToMinToday = Math.max(
            0,
            dailyTargetMin - scheduledToday,
          );
          let preferredDuration =
            mode === "reachMin"
              ? Math.min(remainingToMinToday, remainingToMaxToday)
              : remainingToMaxToday;
          preferredDuration = Math.min(preferredDuration, remainingForTaskNow);
          if (preferredDuration <= 0) break;

          // Tính ràng buộc slot riêng cho từng task (tôn trọng Routine linkedTeamIds!)
          const constraints = buildTaskSlotConstraintsForDate({
            date: new Date(currentDate),
            dateStr,
            task,
            scheduledBusySlots: dayScheduledBusySlots,
            outsideAvailabilityBusySlots,
            userRoutines,
          });

          let usedTeamRoutineWindow = constraints.matchedRoutineTitles.length > 0;
          let activeBusySlots = constraints.primaryBusySlots;

          let { slot: optimalSlot, duration: actualDuration } =
            findOptimalSlotWithFallback({
              preferredDuration,
              minDuration: Math.min(minChunkMinutes, preferredDuration),
              stepMinutes,
              preferredTimeOfDay,
              productivityScores,
              busySlots: activeBusySlots,
              date: new Date(currentDate),
              workHours: dynamicWorkHours,
              bufferMinutes: 15,
              currentTime: now,
            });

          // Nếu task nhóm có gắn Routine nhưng khung giờ làm đã kín → fallback sang giờ rảnh
          if (
            (!optimalSlot || actualDuration <= 0) &&
            constraints.matchedRoutineTitles.length > 0
          ) {
            usedTeamRoutineWindow = false;
            activeBusySlots = constraints.fallbackBusySlots;
            const fallbackResult = findOptimalSlotWithFallback({
              preferredDuration,
              minDuration: Math.min(minChunkMinutes, preferredDuration),
              stepMinutes,
              preferredTimeOfDay,
              productivityScores,
              busySlots: activeBusySlots,
              date: new Date(currentDate),
              workHours: dynamicWorkHours,
              bufferMinutes: 15,
              currentTime: now,
            });
            optimalSlot = fallbackResult.slot;
            actualDuration = fallbackResult.duration;
          }

          if (!optimalSlot || actualDuration <= 0) break;

          const intendedEnd = new Date(
            optimalSlot.start.getTime() + actualDuration * 60 * 1000,
          );
          const conflict = intervalScheduler.checkConflict(
            {
              start: optimalSlot.start,
              end: intendedEnd,
              taskId: String(task._id),
            },
            activeBusySlots,
          );

          let finalSlot = optimalSlot;
          let rescheduled = false;
          if (conflict.hasConflict && conflict.suggestedNewSlot) {
            finalSlot = {
              start: conflict.suggestedNewSlot.start,
              end: new Date(
                conflict.suggestedNewSlot.start.getTime() +
                  actualDuration * 60 * 1000,
              ),
              duration: actualDuration,
              productivityScore: 0.5,
            };
            stats.aiConflictsDetected++;
            stats.autoRescheduled++;
            rescheduled = true;
          } else {
            finalSlot = {
              ...optimalSlot,
              end: intendedEnd,
              duration: actualDuration,
            };
            stats.productivityOptimized++;
          }

          const hour = finalSlot.start.getHours();
          const prodScore = productivityScores.get(hour)?.score || 0.5;
          const sessionId = `session_${++sessionCounter}_${String(task._id)}_${dateStr}`;

          const reasonText = rescheduled
            ? "Tự động dời do trùng lịch"
            : usedTeamRoutineWindow && constraints.matchedRoutineTitles[0]
              ? `Khung "${constraints.matchedRoutineTitles[0]}" · hiệu suất ${(prodScore * 100).toFixed(0)}%`
              : `Giờ làm việc hiệu quả (${(prodScore * 100).toFixed(0)}%)`;

          daySchedule.tasks.push({
            sessionId,
            taskId: String(task._id),
            title: task.title,
            priority: task.priority || "medium",
            suggestedTime: formatTimeRange(finalSlot.start, finalSlot.end),
            reason: reasonText,
            createSubtask: true,
            algorithmUsed: rescheduled
              ? "interval-scheduler"
              : usedTeamRoutineWindow
                ? "team-routine-matched"
                : "productivity-optimized",
            productivityScore: prodScore,
          });

          // Chỉ ghi vào lịch bận thực tế của ngày (không ghi đè luật Routine của task khác)
          dayScheduledBusySlots.push({
            start: finalSlot.start,
            end: finalSlot.end,
            taskId: String(task._id),
          });
          scheduledBusySlotsByDate.set(dateStr, dayScheduledBusySlots);

          const scheduledMinutes =
            (finalSlot.end.getTime() - finalSlot.start.getTime()) / (1000 * 60);
          mapForDay.set(String(task._id), scheduledToday + scheduledMinutes);
          dailyScheduledMinutesByTask.set(dateStr, mapForDay);

          remainingMinutesByTaskId.set(
            String(task._id),
            Math.max(0, remainingForTaskNow - scheduledMinutes),
          );
        }
      };

      if (strategy === "sequential") {
        for (const taskId of sortedTaskIds) {
          if ((remainingMinutesByTaskId.get(taskId) || 0) <= 0) continue;
          const task = tasks.find((t) => String(t._id) === taskId);
          if (!task) continue;
          await scheduleTaskChunksForDay(task, "fillMax");
          break;
        }
      } else {
        for (const taskId of sortedTaskIds) {
          const task = tasks.find((t) => String(t._id) === taskId);
          if (task) await scheduleTaskChunksForDay(task, "reachMin");
        }
        for (const taskId of sortedTaskIds) {
          const task = tasks.find((t) => String(t._id) === taskId);
          if (task) await scheduleTaskChunksForDay(task, "fillMax");
        }
        for (const taskId of sortedTaskIds) {
          const task = tasks.find((t) => String(t._id) === taskId);
          if (task) await scheduleTaskChunksForDay(task, "fillAvailable");
        }
      }

      schedule.push(daySchedule);
      const stillRemaining = Array.from(remainingMinutesByTaskId.values()).some(
        (v) => v > 0,
      );
      if (!stillRemaining) break;

      currentDate.setDate(currentDate.getDate() + 1);
    }

    // 7. Tổng hợp cảnh báo các task còn thiếu giờ
    const remainingItems = tasks
      .map((t: any) => {
        const remaining = remainingMinutesByTaskId.get(String(t._id)) || 0;
        const isTeam = !!t.teamAssignment?.teamId;
        return {
          id: String(t._id),
          title: String(t.title || ""),
          remaining,
          isTeam,
          isLeader: isTeam ? checkIsTeamLeader(t) : false,
        };
      })
      .filter((x) => x.remaining > 0);

    const remainingSummary = remainingItems
      .map((x) => {
        if (x.isTeam) {
          return x.isLeader
            ? `[Việc nhóm] "${x.title}": còn thiếu ${x.remaining} phút (Bạn là Trưởng nhóm, có thể chỉnh sửa/gia hạn deadline)`
            : `[Việc nhóm] "${x.title}": còn thiếu ${x.remaining} phút (Thời gian deadline đã quá hạn/không đủ, yêu cầu Chủ team gia hạn deadline)`;
        }
        return `[Việc cá nhân] "${x.title}": còn thiếu ${x.remaining} phút (Bạn có thể tự chỉnh sửa hoặc gia hạn deadline trực tiếp)`;
      })
      .join("; ");

    remainingItems.forEach((x) => {
      if (warnings.some((w) => w.taskId === x.id)) return;
      const actionAdvice = x.isTeam
        ? x.isLeader
          ? "Bạn là Trưởng nhóm (Leader/Owner), bạn có thể chỉnh sửa và gia hạn deadline cho công việc nhóm này."
          : "Thời gian deadline đã quá hạn hoặc không đủ, yêu cầu Chủ team (Trưởng nhóm) gia hạn deadline."
        : "Đối với công việc cá nhân, bạn có thể tự chỉnh sửa hoặc gia hạn deadline trực tiếp.";

      warnings.push({
        taskId: x.id,
        title: x.title,
        feasible: false,
        daysLeft: 1,
        maxPossibleHours: 0,
        requiredHours: parseFloat((x.remaining / 60).toFixed(1)),
        shortfallHours: parseFloat((x.remaining / 60).toFixed(1)),
        message: `Không đủ thời gian rảnh trước deadline (còn thiếu ${x.remaining} phút). ${actionAdvice}`,
      });
    });

    const latestDeadline = tasks.reduce((max: string | null, t: any) => {
      if (!t.deadline) return max;
      const d = toLocalDateStr(new Date(t.deadline));
      return !max || d > max ? d : max;
    }, null);

    const filteredSchedule = schedule.filter((day) => {
      if (day.tasks.length > 0) return true;
      if (latestDeadline && day.date > latestDeadline) return false;
      return true;
    });

    return {
      schedule: filteredSchedule,
      totalTasks: tasks.length,
      suggestedOrder:
        aiAnalysis.suggestedOrder || tasks.map((t) => String(t._id)),
      personalizationNote:
        (aiAnalysis.personalizationNote ||
          `Lịch trình được tối ưu với ${stats.productivityOptimized} tasks theo thói quen của bạn`) +
        (estimationMetaMap.size > 0
          ? ` | Đã tự động ước tính thời lượng cho ${estimationMetaMap.size} task thiếu dữ liệu.`
          : "") +
        (remainingSummary
          ? ` | ⚠️ Không đủ thời gian trước deadline: ${remainingSummary}.`
          : ""),
      stats,
      warnings: warnings.length > 0 ? warnings : undefined,
      estimationMetadata:
        estimationMetaMap.size > 0
          ? Array.from(estimationMetaMap.values())
          : undefined,
    };
  },

  /**
   * Reschedule task bị miss - dùng algorithm + lịch bận & Routine linkedTeamIds thực tế
   */
  smartReschedule: async (
    userId: string,
    taskId: string,
    fromTime: Date,
    reason: "missed" | "overlapping" | "manual" = "missed",
  ): Promise<{
    newSlot: { start: Date; end: Date } | null;
    alternativeSlots: { start: Date; end: Date; score: number }[];
    advice: string;
  }> => {
    const userObjectId = new Types.ObjectId(userId);
    const task = await taskRepository.findByIdForUser({
      taskId,
      userId: userObjectId,
    });
    if (!task) throw new Error("TASK_NOT_FOUND");

    const now = fromTime && !Number.isNaN(fromTime.getTime()) ? fromTime : new Date();
    const deadline =
      task.deadline || new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const [scheduledTasks, userRoutines] = await Promise.all([
      taskRepository.getScheduledTasks({
        userId: userObjectId,
        startDate: now,
        endDate: deadline,
        excludeTaskIds: [taskId],
      }),
      DailyRoutine.find({ userId: userObjectId, isActive: true }),
    ]);

    const scheduledByDate = new Map<string, TimeInterval[]>();
    for (const st of scheduledTasks) {
      if (st.scheduledTime?.start && st.scheduledTime?.end) {
        const s = new Date(st.scheduledTime.start);
        const e = new Date(st.scheduledTime.end);
        const key = toLocalDateStr(s);
        const list = scheduledByDate.get(key) || [];
        list.push({ start: s, end: e, taskId: String(st._id) });
        scheduledByDate.set(key, list);
      }
    }

    const freeSlots: any[] = [];
    let currentDate = new Date(now);

    while (currentDate <= deadline && freeSlots.length < 5) {
      const dateStr = toLocalDateStr(currentDate);
      const availableSlots = await freeTimeService.getAvailableSlotsForDate(
        userId,
        new Date(currentDate),
      );
      const outsideAvailabilityBusySlots = buildOutsideAvailabilityBusySlots(
        new Date(currentDate),
        availableSlots,
      );
      const constraints = buildTaskSlotConstraintsForDate({
        date: new Date(currentDate),
        dateStr,
        task,
        scheduledBusySlots: scheduledByDate.get(dateStr) || [],
        outsideAvailabilityBusySlots,
        userRoutines,
      });

      let slots = slotFinder.findFreeSlots({
        busySlots: constraints.primaryBusySlots,
        date: new Date(currentDate),
        minDuration: task.estimatedDuration || 60,
        workHours: { start: 0, end: 24 },
      });

      if (slots.length === 0 && constraints.matchedRoutineTitles.length > 0) {
        slots = slotFinder.findFreeSlots({
          busySlots: constraints.fallbackBusySlots,
          date: new Date(currentDate),
          minDuration: task.estimatedDuration || 60,
          workHours: { start: 0, end: 24 },
        });
      }

      freeSlots.push(...slots);
      currentDate.setDate(currentDate.getDate() + 1);
    }

    const scoredSlots = freeSlots
      .map((slot) => ({
        start: slot.start,
        end: slot.end,
        score: slot.productivityScore,
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);

    const bestSlot = scoredSlots[0];
    if (!bestSlot) {
      return {
        newSlot: null,
        alternativeSlots: [],
        advice: "Không tìm thấy slot trống phù hợp",
      };
    }

    return {
      newSlot: {
        start: bestSlot.start,
        end: bestSlot.end,
      },
      alternativeSlots: scoredSlots.slice(1),
      advice:
        reason === "missed"
          ? "Bạn bỏ lỡ task này. Đã tìm slot mới phù hợp với thói quen của bạn."
          : "Đã tìm slot mới không trùng lịch.",
    };
  },
};
