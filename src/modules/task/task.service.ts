import { Types } from "mongoose";
import { Task } from "./task.model";
import { taskRepository } from "./task.repository";
import {
  CreateTaskDto,
  TaskPriority,
  TaskStatus,
  UpdateTaskDto,
} from "./task.dto";
import { getRedis } from "../../services/redis.service";
import { aiService } from "../ai/ai.service";
import { userHabitRepository } from "../user/user-habit.repository";
import { notificationRepository } from "../notification/notification.repository";
import { NotificationType, NotificationPriority } from "../notification/notification.model";
import { notificationQueueService } from "../notification/notification.queue";
import { userRepository } from "../user/user.repository";
import { aiScheduleRepository } from "../ai-schedule/ai-schedule.repository";
import { hybridScheduleService } from "../scheduler/hybrid-schedule.service";
import { Team } from "../team/team.model";
import {
  getIndustry,
  getPosition,
  getLevelInfoForIndustry,
} from "../catalog/catalog.data";

export type PublicTask = {
  id: string;
  title: string;
  description?: string;
  status: string;
  priority: string;
  startAt?: Date;
  deadline?: Date;
  tags: string[];
  type?: "event" | "todo" | "appointment";
  allDay?: boolean;
  guests: string[];
  guestDetails?: Array<{
    guestId: string;
    email: string;
    name: string;
    avatar?: string;
    permission: "edit_event" | "view_guest_list" | "invite_others";
    status?: "pending" | "accepted" | "declined";
  }>;
  location?: string;
  visibility: "default" | "public" | "private";
  reminderMinutes?: number;
  recurrence?: string;
  meetingLink?: string;
  userId: string;
  parentTaskId?: string;
  teamAssignment?: {
    teamId: string;
    assigneeId: string;
    assigneeEmail?: string;
    assigneeName?: string;
    assignedBy?: string;
    assignedAt?: Date;
    startAt?: Date;
  };
  aiBreakdown: {
    title: string;
    status: string;
    estimatedDuration?: number;
    difficulty?: "easy" | "medium" | "hard";
    description?: string;
    scheduledDate?: string;
    scheduledTime?: string;
  }[];
  subtasks?: {
    title: string;
    status: string;
    estimatedDuration?: number;
    difficulty?: "easy" | "medium" | "hard";
    description?: string;
  }[];
  aiChatHistory?: Array<{
    role: "user" | "assistant";
    content: string;
    suggestedBreakdown?: Array<{
      title: string;
      estimatedDuration?: number;
      description?: string;
      difficulty?: "easy" | "medium" | "hard";
    }>;
    timestamp?: Date;
  }>;
  estimatedDuration?: number;
  dailyTargetDuration?: number;
  dailyTargetMin?: number;
  reminderAt?: Date;
  scheduledTime?: {
    start: Date;
    end: Date;
    aiPlanned: boolean;
    reason?: string;
  };
  isOverdue?: boolean;
  extensionRequest?: {
    requestedBy: string;
    requestedByName: string;
    requestedAt: Date;
    requestedDeadline: Date;
    reason?: string;
    status: "pending" | "approved" | "rejected";
    reviewedBy?: string;
    reviewedAt?: Date;
  };
  createdAt: Date;
  updatedAt: Date;
};

const toPublicTask = (t: any): PublicTask => {
  return {
    id: String(t._id),
    title: t.title,
    description: t.description,
    status: (t.status === "todo" && t.scheduledTime?.start) ? "scheduled" : t.status,
    priority: t.priority,
    startAt: t.startAt ?? t.teamAssignment?.startAt ?? t.scheduledTime?.start,
    deadline: t.deadline ?? t.scheduledTime?.end,
    tags: t.tags ?? [],
    type: t.type,
    allDay: t.allDay,
    guests: t.guests ?? [],
    guestDetails: t.guestDetails
      ? (t.guestDetails as any[]).map((g: any) => ({
          guestId: String(g.guestId),
          email: g.email,
          name: g.name,
          avatar: g.avatar,
          permission: g.permission,
          status: g.status,
        }))
      : undefined,
    location: t.location,
    visibility: t.visibility ?? "default",
    reminderMinutes: t.reminderMinutes,
    recurrence: t.recurrence,
    meetingLink: t.meetingLink,
    userId: String(t.userId),
    parentTaskId: t.parentTaskId ? String(t.parentTaskId) : undefined,
    teamAssignment:
      t.teamAssignment && t.teamAssignment.teamId
        ? {
            teamId: String(t.teamAssignment.teamId),
            assigneeId: String(t.teamAssignment.assigneeId),
            assigneeEmail: t.teamAssignment.assigneeEmail,
            assigneeName: t.teamAssignment.assigneeName,
            assignedBy: t.teamAssignment.assignedBy
              ? String(t.teamAssignment.assignedBy)
              : undefined,
            assignedAt: t.teamAssignment.assignedAt,
            startAt: t.teamAssignment.startAt,
          }
        : undefined,
    aiBreakdown: (t.aiBreakdown ?? []).map((x: any) => ({
      title: x.title,
      status: x.status,
      estimatedDuration: x.estimatedDuration,
      difficulty: x.difficulty,
      description: x.description,
    })),
    subtasks: (t.aiBreakdown ?? []).map((x: any) => ({
      title: x.title,
      status: x.status,
      estimatedDuration: x.estimatedDuration,
      difficulty: x.difficulty,
      description: x.description,
    })),
    aiChatHistory: (t.aiChatHistory ?? []).map((c: any) => ({
      role: c.role,
      content: c.content,
      suggestedBreakdown: c.suggestedBreakdown,
      timestamp: c.timestamp,
    })),
    estimatedDuration: t.estimatedDuration,
    dailyTargetDuration: t.dailyTargetDuration,
    dailyTargetMin: t.dailyTargetMin,
    scheduledTime: t.scheduledTime,
    isOverdue: Boolean(
      (t.deadline ?? t.scheduledTime?.end) &&
      new Date(t.deadline ?? t.scheduledTime?.end).getTime() < Date.now() &&
      t.status !== "completed" &&
      t.status !== "cancelled"
    ),
    extensionRequest:
      t.extensionRequest && t.extensionRequest.requestedDeadline
        ? {
            requestedBy: String(t.extensionRequest.requestedBy),
            requestedByName: t.extensionRequest.requestedByName,
            requestedAt: t.extensionRequest.requestedAt,
            requestedDeadline: t.extensionRequest.requestedDeadline,
            reason: t.extensionRequest.reason,
            status: t.extensionRequest.status,
            reviewedBy: t.extensionRequest.reviewedBy
              ? String(t.extensionRequest.reviewedBy)
              : undefined,
            reviewedAt: t.extensionRequest.reviewedAt,
          }
        : undefined,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
};

type BreakdownProfile = {
  industryCode?: string;
  industryLabel?: string;
  positionCode?: string;
  positionLabel?: string;
  levelCode?: string;
  levelLabel?: string;
};

const LEVEL_SENIORITY: Record<string, number> = {
  intern: 1,
  student: 1,
  fresher: 2,
  junior: 3,
  middle: 4,
  senior: 5,
  lead: 6,
  manager: 6,
  pm: 6,
  lecturer: 6,
};

const buildProfileFromTeamMember = (
  team: any,
  member: any,
): BreakdownProfile | undefined => {
  if (!member) return undefined;
  const industry = getIndustry(team?.industry);
  const position = getPosition(team?.industry, member.position);
  const levelInfo = getLevelInfoForIndustry(team?.industry, member.level);
  return {
    industryCode: team?.industry,
    industryLabel: industry?.label,
    positionCode: member.position,
    positionLabel: position?.label,
    levelCode: member.level,
    levelLabel: levelInfo?.label,
  };
};

const resolveBreakdownProfile = async (
  task: any,
): Promise<BreakdownProfile | undefined> => {
  // 1) Preferred: profile from explicit team assignment
  const teamId = task?.teamAssignment?.teamId;
  const assigneeId = task?.teamAssignment?.assigneeId;
  if (teamId && assigneeId) {
    try {
      const team = await Team.findById(teamId).lean<any>().exec();
      const member = team?.members?.find(
        (m: any) => String(m.userId) === String(assigneeId),
      );
      const profile = buildProfileFromTeamMember(team, member);
      if (profile) return profile;
    } catch {
      // fall through to fallback
    }
  }

  // 2) Fallback: use the task owner's HIGHEST-seniority team membership
  const ownerId = task?.userId;
  if (!ownerId) return undefined;

  try {
    const teams = await Team.find({
      "members.userId": new Types.ObjectId(String(ownerId)),
      isArchived: false,
    })
      .lean<any[]>()
      .exec();

    let best: BreakdownProfile | undefined;
    let bestScore = -1;
    for (const team of teams || []) {
      const member = team.members?.find(
        (m: any) => String(m.userId) === String(ownerId),
      );
      if (!member) continue;
      const score =
        (LEVEL_SENIORITY[String(member.level || "")] || 0) +
        (member.position ? 0.1 : 0);
      if (score > bestScore) {
        const profile = buildProfileFromTeamMember(team, member);
        if (profile) {
          best = profile;
          bestScore = score;
        }
      }
    }
    return best;
  } catch {
    return undefined;
  }
};

const generateInviteEmailHtml = (params: {
  taskTitle: string;
  organizerName: string;
  organizerEmail: string;
  startTime?: Date | string;
  endTime?: Date | string;
  location?: string;
  meetingLink?: string;
  description?: string;
}): string => {
  const startDate = params.startTime ? new Date(params.startTime) : null;
  const endDate = params.endTime ? new Date(params.endTime) : null;
  const timeStr = startDate && !isNaN(startDate.getTime())
    ? `${startDate.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", dateStyle: "full", timeStyle: "short" })}${
        endDate && !isNaN(endDate.getTime())
          ? ` - ${endDate.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Ho_Chi_Minh" })}`
          : ""
      }`
    : "Không có thời gian cụ thể";

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Lời mời tham gia: ${params.taskTitle}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f4f6f8; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #202124;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f4f6f8; padding: 30px 10px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width: 580px; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
          <!-- Header Bar -->
          <tr>
            <td style="background: linear-gradient(135deg, #1a73e8 0%, #0d47a1 100%); padding: 24px 32px; color: #ffffff;">
              <span style="font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 1px; opacity: 0.85; display: block; margin-bottom: 6px;">LỜI MỜI CUỘC HỌP</span>
              <h1 style="margin: 0; font-size: 22px; font-weight: 700; line-height: 1.3; color: #ffffff;">${params.taskTitle}</h1>
            </td>
          </tr>

          <!-- Main Content -->
          <tr>
            <td style="padding: 28px 32px;">
              <p style="margin: 0 0 20px 0; font-size: 15px; line-height: 1.6; color: #3c4043;">
                Xin chào,<br>
                <strong>${params.organizerName}</strong> (<a href="mailto:${params.organizerEmail}" style="color: #1a73e8; text-decoration: none;">${params.organizerEmail}</a>) đã mời bạn tham gia một cuộc họp với thông tin chi tiết dưới đây:
              </p>

              <!-- Info Card -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f8fafd; border: 1px solid #e1e7f0; border-radius: 8px; margin-bottom: 24px;">
                <tr>
                  <td style="padding: 18px 20px;">
                    <div style="margin-bottom: 12px; font-size: 14px; line-height: 1.5;">
                      <span style="font-weight: 600; color: #5f6368; display: inline-block; width: 100px;">📅 Thời gian:</span>
                      <strong style="color: #1a73e8;">${timeStr}</strong>
                    </div>
                    ${
                      params.location
                        ? `<div style="margin-bottom: 12px; font-size: 14px; line-height: 1.5;">
                            <span style="font-weight: 600; color: #5f6368; display: inline-block; width: 100px;">📍 Địa điểm:</span>
                            <span style="color: #202124;">${params.location}</span>
                          </div>`
                        : ""
                    }
                    ${
                      params.meetingLink
                        ? `<div style="margin-bottom: 12px; font-size: 14px; line-height: 1.5;">
                            <span style="font-weight: 600; color: #5f6368; display: inline-block; width: 100px;">📹 Link họp:</span>
                            <a href="${params.meetingLink}" target="_blank" style="color: #1a73e8; font-weight: 600; text-decoration: underline;">${params.meetingLink}</a>
                          </div>`
                        : ""
                    }
                    ${
                      params.description
                        ? `<div style="margin-top: 14px; padding-top: 12px; border-top: 1px dashed #d2dbe8; font-size: 14px; line-height: 1.5;">
                            <span style="font-weight: 600; color: #5f6368; display: block; margin-bottom: 4px;">📝 Ghi chú:</span>
                            <span style="color: #3c4043; white-space: pre-wrap;">${params.description}</span>
                          </div>`
                        : ""
                    }
                  </td>
                </tr>
              </table>

              ${
                params.meetingLink
                  ? `<div style="text-align: center; margin-bottom: 24px;">
                      <a href="${params.meetingLink}" target="_blank" style="display: inline-block; background-color: #1a73e8; color: #ffffff; text-decoration: none; padding: 12px 28px; border-radius: 6px; font-weight: 600; font-size: 15px; box-shadow: 0 2px 6px rgba(26,115,232,0.3);">
                        👉 Tham gia cuộc họp ngay
                      </a>
                    </div>`
                  : ""
              }

              <p style="margin: 0; font-size: 13px; color: #70757a; line-height: 1.5;">
                Vui lòng kiểm tra và sắp xếp thời gian tham gia đúng giờ.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #fafbfc; border-top: 1px solid #edf0f5; padding: 18px 32px; text-align: center; font-size: 12px; color: #9aa0a6;">
              Email thông báo tự động từ hệ thống TaskMind. Vui lòng không phản hồi trực tiếp email này.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

const sendGuestInvites = async (params: {
  userId: string;
  task: PublicTask;
  previousGuests?: string[];
}): Promise<void> => {
  const { userId, task, previousGuests = [] } = params;

  if (!task.guests || task.guests.length === 0) return;

  const newGuests = task.guests.filter((g) => !previousGuests.includes(g));
  if (newGuests.length === 0) return;

  const organizer = await userRepository.findById(userId);
  if (!organizer) return;

  const organizerName = organizer.name || organizer.email;
  const organizerEmail = organizer.email;

  for (const guestEmail of newGuests) {
    if (guestEmail === organizerEmail.toLowerCase()) continue;

    const html = generateInviteEmailHtml({
      taskTitle: task.title,
      organizerName,
      organizerEmail,
      startTime: task.scheduledTime?.start,
      endTime: task.scheduledTime?.end,
      location: task.location,
      meetingLink: task.meetingLink,
      description: task.description,
    });

    try {
      await notificationQueueService.addInviteEmail({
        to: guestEmail,
        subject: `Lời mời tham gia: ${task.title}`,
        html,
        taskTitle: task.title,
        organizerEmail,
      });
    } catch (queueErr) {
      console.warn("[TaskService] Queue failed, sending invite email directly:", queueErr);
      try {
        const { emailService } = await import("../notification/email.service");
        await emailService.send({
          to: guestEmail,
          subject: `Lời mời tham gia: ${task.title}`,
          html,
        });
      } catch (directErr) {
        console.error("[TaskService] Direct invite email send failed:", directErr);
      }
    }
  }
};

const removeTaskSessionsFromActiveSchedules = async (
  userId: string,
  taskIds: string | string[],
): Promise<void> => {
  const ids = Array.isArray(taskIds)
    ? taskIds.map((id) => String(id))
    : [String(taskIds)];
  const idSet = new Set(ids);

  const { AISchedule } = await import("../ai-schedule/ai-schedule.model");
  const schedules = await AISchedule.find({
    userId: new Types.ObjectId(userId),
    isActive: true,
  }).exec();

  for (const schedule of schedules) {
    let modified = false;
    for (const day of schedule.schedule) {
      const before = day.tasks.length;
      day.tasks = day.tasks.filter((s) => !idSet.has(String(s.taskId)));
      if (day.tasks.length !== before) modified = true;
    }

    if (modified) {
      schedule.schedule = schedule.schedule.filter(
        (day) => day.tasks.length > 0,
      );
      schedule.sourceTasks = schedule.sourceTasks.filter(
        (id) => !idSet.has(id),
      );
      if (schedule.schedule.length === 0) {
        schedule.isActive = false;
        schedule.markModified("isActive");
      }
      schedule.markModified("schedule");
      schedule.markModified("sourceTasks");
      await schedule.save();
    }
  }
};

type TaskListResult = {
  items: PublicTask[];
  page: number;
  limit: number;
  total: number;
};

const tasksListCacheKey = (params: {
  userId: string;
  status?: TaskStatus | "overdue";
  priority?: TaskPriority;
  keyword?: string;
  deadlineFrom?: Date;
  deadlineTo?: Date;
  page: number;
  limit: number;
}): string => {
  const parts = [
    `tasks:user:${params.userId}`,
    `status=${params.status ?? ""}`,
    `priority=${params.priority ?? ""}`,
    `keyword=${params.keyword ?? ""}`,
    `deadlineFrom=${params.deadlineFrom ? params.deadlineFrom.toISOString() : ""}`,
    `deadlineTo=${params.deadlineTo ? params.deadlineTo.toISOString() : ""}`,
    `page=${params.page}`,
    `limit=${params.limit}`,
  ];
  return parts.join(":");
};

const tasksOverdueCacheKey = (params: {
  userId: string;
  page: number;
  limit: number;
}): string => {
  return `tasks:user:${params.userId}:overdue:page=${params.page}:limit=${params.limit}`;
};

const getTasksCacheTtlSeconds = (): number => {
  const min = 60;
  const max = 180;
  return Math.floor(Math.random() * (max - min + 1)) + min;
};

const parseCachedTaskList = (raw: string): TaskListResult => {
  const obj = JSON.parse(raw) as Omit<TaskListResult, "items"> & {
    items: (Omit<
      PublicTask,
      | "deadline"
      | "startAt"
      | "reminderAt"
      | "createdAt"
      | "updatedAt"
      | "dailyTargetDuration"
      | "dailyTargetMin"
    > & {
      startAt?: string;
      deadline?: string;
      reminderAt?: string;
      createdAt: string;
      updatedAt: string;
      dailyTargetDuration?: number;
      dailyTargetMin?: number;
    })[];
  };

  return {
    ...obj,
    items: obj.items.map((t) => ({
      ...t,
      startAt: t.startAt ? new Date(t.startAt) : undefined,
      deadline: t.deadline ? new Date(t.deadline) : undefined,
      reminderAt: t.reminderAt ? new Date(t.reminderAt) : undefined,
      createdAt: new Date(t.createdAt),
      updatedAt: new Date(t.updatedAt),
      dailyTargetDuration: t.dailyTargetDuration,
      dailyTargetMin: t.dailyTargetMin,
    })),
  };
};

const invalidateTasksCache = async (userId: string): Promise<void> => {
  try {
    const redis = getRedis();
    const prefix = `tasks:user:${userId}`;
    const keys: string[] = [];

    let cursor = "0";
    do {
      const [next, batch] = await redis.scan(
        cursor,
        "MATCH",
        `${prefix}*`,
        "COUNT",
        200,
      );
      cursor = next;
      if (Array.isArray(batch) && batch.length) {
        keys.push(...batch);
      }
    } while (cursor !== "0");

    if (keys.length) {
      await redis.del(...keys);
    }
  } catch (_err) {
    return;
  }
};

export const taskService = {
  create: async (userId: string, dto: CreateTaskDto): Promise<PublicTask> => {
    const title = dto.title?.trim();
    if (!title) {
      throw new Error("INVALID_TITLE");
    }

    const parentTaskId = dto.parentTaskId
      ? new Types.ObjectId(dto.parentTaskId)
      : undefined;

    const guestDetails = dto.guestDetails
      ? dto.guestDetails.map((g) => ({
          guestId: new Types.ObjectId(g.guestId),
          email: g.email,
          name: g.name,
          avatar: g.avatar,
          permission: g.permission,
          status: g.status,
        }))
      : undefined;

    const effectiveStartAt =
      dto.startAt ??
      (dto.scheduledTime?.start ? new Date(dto.scheduledTime.start) : undefined);
    const effectiveDeadline =
      dto.deadline ??
      (dto.scheduledTime?.end ? new Date(dto.scheduledTime.end) : undefined);
    const effectiveStatus: TaskStatus =
      dto.status ?? (dto.scheduledTime?.start ? "scheduled" : "todo");

    const doc = await taskRepository.create({
      title,
      description: dto.description,
      status: effectiveStatus,
      type: dto.type,
      allDay: dto.allDay,
      guests: dto.guests,
      guestDetails,
      location: dto.location,
      visibility: dto.visibility,
      reminderMinutes: dto.reminderMinutes,
      recurrence: dto.recurrence,
      meetingLink: dto.meetingLink,
      startAt: effectiveStartAt,
      deadline: effectiveDeadline,
      priority: dto.priority,
      tags: dto.tags,
      userId: new Types.ObjectId(userId),
      reminderAt: dto.reminderAt,
      estimatedDuration: dto.estimatedDuration,
      dailyTargetDuration: dto.dailyTargetDuration,
      dailyTargetMin: dto.dailyTargetMin,
      parentTaskId,
      scheduledTime: dto.scheduledTime
        ? {
            start: dto.scheduledTime.start,
            end: dto.scheduledTime.end,
            aiPlanned: dto.scheduledTime.aiPlanned ?? false,
            reason: dto.scheduledTime.reason,
          }
        : undefined,
    });

    taskService.autoBreakdown(userId, String(doc._id)).catch((error) => {
      console.error("[AutoBreakdown] Failed for task:", doc._id, error.message);
    });

    await invalidateTasksCache(userId);

    const publicTask = toPublicTask(doc);

    if (dto.guests && dto.guests.length > 0) {
      sendGuestInvites({ userId, task: publicTask }).catch((err) => {
        console.error(
          "[TaskService] Failed to send guest invites:",
          err.message,
        );
      });
    }

    return publicTask;
  },

  getById: async (userId: string, taskId: string): Promise<PublicTask> => {
    const doc = await taskRepository.findByIdForUser({
      taskId,
      userId: new Types.ObjectId(userId),
    });
    if (!doc) {
      throw new Error("TASK_FORBIDDEN");
    }
    return toPublicTask(doc);
  },

  update: async (
    userId: string,
    taskId: string,
    dto: UpdateTaskDto,
  ): Promise<PublicTask> => {
    const title = dto.title !== undefined ? dto.title.trim() : undefined;
    if (title !== undefined && title.length === 0) {
      throw new Error("INVALID_TITLE");
    }

    const currentTask = await taskRepository.findByIdForUser({
      taskId,
      userId: new Types.ObjectId(userId),
    });

    if (!currentTask) {
      throw new Error("TASK_FORBIDDEN");
    }

    if (currentTask.teamAssignment?.teamId) {
      const isCoreTeamFieldUpdate =
        dto.title !== undefined ||
        dto.description !== undefined ||
        dto.priority !== undefined ||
        dto.status !== undefined ||
        dto.deadline !== undefined ||
        dto.startAt !== undefined;

      if (isCoreTeamFieldUpdate) {
        const teamId = String(currentTask.teamAssignment.teamId);
        throw new Error(`TEAM_TASK_EDIT_RESTRICTED:${teamId}`);
      }
    }

    const guestDetails = dto.guestDetails
      ? dto.guestDetails.map((g) => ({
          guestId: new Types.ObjectId(g.guestId),
          email: g.email,
          name: g.name,
          avatar: g.avatar,
          permission: g.permission,
          status: g.status,
        }))
      : undefined;

    const updated = await taskRepository.updateByIdForUser(
      {
        taskId,
        userId: new Types.ObjectId(userId),
      },
      {
        title,
        description: dto.description,
        type: dto.type,
        allDay: dto.allDay,
        guests: dto.guests,
        guestDetails,
        location: dto.location,
        visibility: dto.visibility,
        reminderMinutes: dto.reminderMinutes,
        recurrence: dto.recurrence,
        meetingLink: dto.meetingLink,
        status: dto.status,
        priority: dto.priority,
        startAt: dto.startAt,
        deadline: dto.deadline,
        tags: dto.tags,
        reminderAt: dto.reminderAt,
        aiBreakdown: dto.aiBreakdown,
        estimatedDuration: dto.estimatedDuration,
        dailyTargetDuration: dto.dailyTargetDuration,
        dailyTargetMin: dto.dailyTargetMin,
        scheduledTime: dto.scheduledTime,
      },
    );

    if (dto.scheduledTime && updated) {
      try {
        const deletedCount = await notificationRepository.deleteByTaskId(
          new Types.ObjectId(userId),
          taskId,
          [
            NotificationType.SCHEDULED_TASK_ALERT,
            NotificationType.DEADLINE_ALERT,
          ],
        );
        if (deletedCount > 0) {
          console.log(
            `[TaskUpdate] Deleted ${deletedCount} old scheduled notifications for task ${taskId} due to scheduledTime change`,
          );
        }
      } catch (err: any) {
        console.error(
          `[TaskUpdate] Failed to delete old notifications: ${err.message}`,
        );
      }
    }

    if (!updated) {
      throw new Error("TASK_FORBIDDEN");
    }

    if (dto.status === "todo") {
      await removeTaskSessionsFromActiveSchedules(userId, taskId);
    }

    if (dto.status === "completed" && currentTask.status !== "completed") {
      const completedAt = new Date();
      const hour = completedAt.getHours();
      const dayOfWeek = completedAt.getDay();
      const duration = Math.floor(
        (completedAt.getTime() - currentTask.createdAt.getTime()) / (1000 * 60),
      );

      await userHabitRepository.addCompletionHistory(userId, {
        hour,
        dayOfWeek,
        completed: true,
        duration,
      });
    }

    await invalidateTasksCache(userId);

    const publicTask = toPublicTask(updated);

    if (dto.guests && dto.guests.length > 0) {
      const previousGuests = (currentTask.guests || []).map((g: string) =>
        g.toLowerCase(),
      );
      sendGuestInvites({ userId, task: publicTask, previousGuests }).catch(
        (err) => {
          console.error(
            "[TaskService] Failed to send guest invites:",
            err.message,
          );
        },
      );
    }

    return publicTask;
  },

  delete: async (
    userId: string,
    taskId: string,
  ): Promise<{ message: string }> => {
    const userObjectId = new Types.ObjectId(userId);

    const currentTask = await taskRepository.findByIdForUser({
      taskId,
      userId: userObjectId,
    });
    if (!currentTask) {
      throw new Error("TASK_FORBIDDEN");
    }
    if (currentTask.teamAssignment?.teamId) {
      const teamId = String(currentTask.teamAssignment.teamId);
      throw new Error(`TEAM_TASK_DELETE_RESTRICTED:${teamId}`);
    }

    const childTaskIds = await taskRepository.findTaskIdsByParentTaskId({
      parentTaskId: taskId,
      userId: userObjectId,
    });

    const deleted = await taskRepository.deleteByIdForUser({
      taskId,
      userId: userObjectId,
    });
    if (!deleted) {
      throw new Error("TASK_FORBIDDEN");
    }

    const deletedChildrenCount = await taskRepository.deleteManyByParentTaskId({
      parentTaskId: taskId,
      userId: userObjectId,
    });

    if (deletedChildrenCount > 0) {
      console.log(
        `[TaskDelete] Đã xóa ${deletedChildrenCount} task con của task ${taskId}`,
      );
    }

    await removeTaskSessionsFromActiveSchedules(userId, [
      taskId,
      ...childTaskIds,
    ]);

    await invalidateTasksCache(userId);
    return { message: "Xóa task thành công" };
  },

  deleteMany: async (
    userId: string,
    taskIds: string[],
  ): Promise<{ deletedCount: number; message: string }> => {
    const userObjectId = new Types.ObjectId(userId);
    let deletedCount = 0;
    const allDeletedIds: string[] = [];

    for (const taskId of taskIds) {
      if (!Types.ObjectId.isValid(taskId)) continue;
      const currentTask = await taskRepository.findByIdForUser({
        taskId,
        userId: userObjectId,
      });
      if (!currentTask) continue;
      if (currentTask.teamAssignment?.teamId) continue;

      const childTaskIds = await taskRepository.findTaskIdsByParentTaskId({
        parentTaskId: taskId,
        userId: userObjectId,
      });

      const deleted = await taskRepository.deleteByIdForUser({
        taskId,
        userId: userObjectId,
      });
      if (deleted) {
        deletedCount++;
        allDeletedIds.push(taskId, ...childTaskIds);
        await taskRepository.deleteManyByParentTaskId({
          parentTaskId: taskId,
          userId: userObjectId,
        });
      }
    }

    if (allDeletedIds.length > 0) {
      await removeTaskSessionsFromActiveSchedules(userId, allDeletedIds);
      await invalidateTasksCache(userId);
    }

    return {
      deletedCount,
      message: `Đã xóa thành công ${deletedCount} công việc`,
    };
  },

  deleteAll: async (
    userId: string,
  ): Promise<{ deletedCount: number; message: string }> => {
    const userObjectId = new Types.ObjectId(userId);
    const personalTasks = await Task.find({
      userId: userObjectId,
      $or: [
        { "teamAssignment.teamId": { $exists: false } },
        { "teamAssignment.teamId": null },
      ],
    }).select("_id");

    const taskIds = personalTasks.map((t) => String(t._id));
    if (taskIds.length === 0) {
      return { deletedCount: 0, message: "Không có công việc cá nhân nào để xóa" };
    }

    const res = await Task.deleteMany({
      _id: { $in: personalTasks.map((t) => t._id) },
    });

    await removeTaskSessionsFromActiveSchedules(userId, taskIds);
    await invalidateTasksCache(userId);

    return {
      deletedCount: res.deletedCount || 0,
      message: `Đã xóa sạch toàn bộ ${res.deletedCount || 0} công việc cá nhân`,
    };
  },

  aiBreakdown: async (userId: string, taskId: string): Promise<PublicTask> => {
    const task = await taskRepository.findByIdForUser({
      taskId,
      userId: new Types.ObjectId(userId),
    });
    if (!task) {
      throw new Error("TASK_FORBIDDEN");
    }

    if (task.estimatedDuration == null) {
      await hybridScheduleService.estimateTaskPlanningInputs(
        userId,
        task,
        task.startAt ?? new Date(),
      );
    }

    const { AISchedule } = await import("../ai-schedule/ai-schedule.model");
    const activeSchedules = await AISchedule.find({
      userId: new Types.ObjectId(userId),
      isActive: true,
      sourceTasks: taskId,
    }).lean();

    type Slot = {
      date: string;
      day: string;
      time: string;
      durationMinutes: number;
    };
    const slots: Slot[] = [];
    for (const schedule of activeSchedules) {
      for (const day of schedule.schedule) {
        for (const session of day.tasks) {
          if (String(session.taskId) === taskId) {
            let durationMinutes = 60;
            const m = session.suggestedTime.match(
              /(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/,
            );
            if (m) {
              durationMinutes =
                parseInt(m[3]) * 60 +
                parseInt(m[4]) -
                (parseInt(m[1]) * 60 + parseInt(m[2]));
            }
            slots.push({
              date: day.date,
              day: day.day,
              time: session.suggestedTime,
              durationMinutes,
            });
          }
        }
      }
    }
    slots.sort((a, b) => a.date.localeCompare(b.date));

    const totalSlotMinutes = slots.reduce(
      (sum, s) => sum + s.durationMinutes,
      0,
    );
    const normalizedEstimatedDuration =
      task.estimatedDuration ??
      (totalSlotMinutes > 0 ? totalSlotMinutes : undefined);
    const targetTotalMinutes = normalizedEstimatedDuration;

    const profile = await resolveBreakdownProfile(task);

    const breakdown = await aiService.taskBreakdown(userId, {
      title: task.title,
      deadline: task.deadline,
      description: task.description,
      totalMinutes: targetTotalMinutes,
      profile,
      slots: slots.length > 0 ? slots : undefined,
    });

    const stepsWithSlot = breakdown.steps.map((s, i) => {
      let assignedSlot: Slot | undefined;

      if (slots.length === 0) {
        assignedSlot = undefined;
      } else if (slots.length === breakdown.steps.length) {
        // Chẵn → 1-1
        assignedSlot = slots[i];
      } else {
        // Không chẵn → phân bổ theo tỷ lệ tích lũy
        const totalSubtaskMinutes = breakdown.steps.reduce(
          (sum: number, step: { estimatedDuration?: number }) =>
            sum + (step.estimatedDuration ?? 60),
          0,
        );
        const subtaskStartMinutes = breakdown.steps
          .slice(0, i)
          .reduce(
            (sum: number, step: { estimatedDuration?: number }) =>
              sum + (step.estimatedDuration ?? 60),
            0,
          );
        const subtaskMidMinutes =
          subtaskStartMinutes + (s.estimatedDuration ?? 60) / 2;
        const targetSlotMinute =
          (subtaskMidMinutes / totalSubtaskMinutes) * totalSlotMinutes;

        let accumulated = 0;
        assignedSlot = slots[slots.length - 1];
        for (const slot of slots) {
          accumulated += slot.durationMinutes;
          if (accumulated >= targetSlotMinute) {
            assignedSlot = slot;
            break;
          }
        }
      }

      return {
        title: s.title,
        status: s.status as any,
        estimatedDuration: s.estimatedDuration,
        difficulty: s.difficulty,
        description: s.description,
        scheduledDate: assignedSlot?.date,
        scheduledTime: assignedSlot?.time,
      };
    });

    const updatePayload: any = {
      aiBreakdown: stepsWithSlot,
    };
    if (task.estimatedDuration == null && normalizedEstimatedDuration != null) {
      updatePayload.estimatedDuration = normalizedEstimatedDuration;
    }

    const updated = await taskRepository.updateByIdForUser(
      { taskId, userId: new Types.ObjectId(userId) },
      updatePayload,
    );

    if (!updated) {
      throw new Error("TASK_FORBIDDEN");
    }

    const subtaskTitles = stepsWithSlot.map((s) => s.title);
    await aiScheduleRepository.updateSessionTitlesForTask(
      userId,
      taskId,
      subtaskTitles,
    );

    await invalidateTasksCache(userId);
    return toPublicTask(updated);
  },

  explainEstimation: async (userId: string, taskId: string) => {
    const task = await taskRepository.findByIdForUser({
      taskId,
      userId: new Types.ObjectId(userId),
    });
    if (!task) {
      throw new Error("TASK_FORBIDDEN");
    }

    const explanation = await hybridScheduleService.explainTaskEstimation(
      userId,
      task,
      task.startAt ?? new Date(),
    );

    if (!explanation) {
      return null;
    }

    return {
      ...explanation,
      task: toPublicTask(task),
    };
  },

  autoBreakdown: async (
    userId: string,
    taskId: string,
  ): Promise<{
    breakdown: { title: string; status: string; estimatedDuration?: number }[];
    applied: boolean;
  }> => {
    const userHabits = await userHabitRepository.findByUserId(userId);
    const autoBreakdownEnabled =
      userHabits?.aiPreferences?.autoBreakdown ?? true;

    if (!autoBreakdownEnabled) {
      return { breakdown: [], applied: false };
    }

    const task = await taskRepository.findByIdForUser({
      taskId,
      userId: new Types.ObjectId(userId),
    });

    if (!task) {
      throw new Error("TASK_FORBIDDEN");
    }

    const isComplex =
      task.priority === "high" ||
      task.priority === "urgent" ||
      /(phân tích|thiết kế|xây dựng|develop|implement|code|backend|frontend)/i.test(
        task.title,
      );

    if (!isComplex) {
      return { breakdown: [], applied: false };
    }

    if (task.estimatedDuration == null) {
      await hybridScheduleService.estimateTaskPlanningInputs(
        userId,
        task,
        task.startAt ?? new Date(),
      );
    }

    const profile = await resolveBreakdownProfile(task);

    try {
      const breakdown = await aiService.taskBreakdown(userId, {
        title: task.title,
        deadline: task.deadline,
        description: task.description,
        totalMinutes: task.estimatedDuration,
        profile,
      });

      await taskRepository.updateByIdForUser(
        { taskId, userId: new Types.ObjectId(userId) },
        {
          aiBreakdown: breakdown.steps.map((s) => ({
            title: s.title,
            status: s.status as any,
            estimatedDuration: s.estimatedDuration,
          })),
          estimatedDuration: breakdown.totalEstimatedDuration,
        },
      );

      await invalidateTasksCache(userId);
      return { breakdown: breakdown.steps, applied: true };
    } catch (error) {
      // If AI breakdown fails, return empty but don't throw
      return { breakdown: [], applied: false };
    }
  },

  list: async (
    userId: string,
    params: {
      status?: TaskStatus | "overdue";
      priority?: TaskPriority;
      title?: RegExp;
      keyword?: string;
      deadlineFrom?: Date;
      deadlineTo?: Date;
      page: number;
      limit: number;
    },
  ): Promise<{
    items: PublicTask[];
    page: number;
    limit: number;
    total: number;
  }> => {
    const cacheKey = tasksListCacheKey({
      userId,
      status: params.status,
      priority: params.priority,
      keyword: params.keyword,
      deadlineFrom: params.deadlineFrom,
      deadlineTo: params.deadlineTo,
      page: params.page,
      limit: params.limit,
    });

    try {
      const redis = getRedis();
      const cached = await redis.get(cacheKey);
      if (cached) {
        return parseCachedTaskList(cached);
      }
    } catch (_err) {
      // ignore cache errors
    }

    const { items, total } = await taskRepository.listByUser({
      userId: new Types.ObjectId(userId),
      status: params.status,
      priority: params.priority,
      title: params.title,
      deadlineFrom: params.deadlineFrom,
      deadlineTo: params.deadlineTo,
      page: params.page,
      limit: params.limit,
    });

    const result: TaskListResult = {
      items: items.map(toPublicTask),
      page: params.page,
      limit: params.limit,
      total,
    };

    try {
      const redis = getRedis();
      await redis.set(
        cacheKey,
        JSON.stringify(result),
        "EX",
        getTasksCacheTtlSeconds(),
      );
    } catch (_err) {
      // ignore cache errors
    }

    return result;
  },

  overdue: async (
    userId: string,
    params: { page: number; limit: number },
  ): Promise<{
    items: PublicTask[];
    page: number;
    limit: number;
    total: number;
  }> => {
    const cacheKey = tasksOverdueCacheKey({
      userId,
      page: params.page,
      limit: params.limit,
    });

    try {
      const redis = getRedis();
      const cached = await redis.get(cacheKey);
      if (cached) {
        return parseCachedTaskList(cached);
      }
    } catch (_err) {
      // ignore cache errors
    }

    const { items, total } = await taskRepository.listOverdueByUser({
      userId: new Types.ObjectId(userId),
      now: new Date(),
      page: params.page,
      limit: params.limit,
    });

    const result: TaskListResult = {
      items: items.map(toPublicTask),
      page: params.page,
      limit: params.limit,
      total,
    };

    try {
      const redis = getRedis();
      await redis.set(
        cacheKey,
        JSON.stringify(result),
        "EX",
        getTasksCacheTtlSeconds(),
      );
    } catch (_err) {
      // ignore cache errors
    }

    return result;
  },

  saveAISchedule: async (
    userId: string,
    schedule: {
      sessionId?: string;
      taskId: string;
      title?: string;
      createSubtask?: boolean;
      scheduledTime: {
        start: Date;
        end: Date;
        aiPlanned: boolean;
        reason: string;
      };
    }[],
  ): Promise<{ updated: number; created: number }> => {
    if (!Types.ObjectId.isValid(userId)) {
      throw new Error("USER_ID_INVALID");
    }

    // Group sessions by taskId to efficiently fetch parent tasks
    const sessionsByTaskId = new Map<string, typeof schedule>();
    for (const item of schedule) {
      if (!Types.ObjectId.isValid(item.taskId)) continue;
      const list = sessionsByTaskId.get(item.taskId) || [];
      list.push(item);
      sessionsByTaskId.set(item.taskId, list);
    }

    let createdCount = 0;
    let updatedCount = 0;

    for (const [taskId, sessions] of sessionsByTaskId.entries()) {
      // Get parent task info
      const parentTask = await taskRepository.findByIdForUser({
        taskId,
        userId: new Types.ObjectId(userId),
      });

      if (!parentTask) {
        console.log(`[SaveAISchedule] Parent task not found: ${taskId}`);
        continue;
      }

      // Mark parent task as having AI schedule (but don't set scheduledTime)
      // The actual sessions are represented by subtasks
      if (parentTask.status === "todo") {
        await taskRepository.updateByIdForUser(
          { taskId, userId: new Types.ObjectId(userId) },
          { status: "scheduled" },
        );
        updatedCount++;
      }

      // Create a subtask for each session
      for (let i = 0; i < sessions.length; i++) {
        const session = sessions[i];
        const startTime = session.scheduledTime.start;
        const endTime = session.scheduledTime.end;
        const timeStr = `${startTime.getHours().toString().padStart(2, "0")}:${startTime.getMinutes().toString().padStart(2, "0")}-${endTime.getHours().toString().padStart(2, "0")}:${endTime.getMinutes().toString().padStart(2, "0")}`;

        const subtaskTitle =
          sessions.length === 1
            ? parentTask.title
            : `${parentTask.title} (Phiên ${i + 1}/${sessions.length})`;

        try {
          await taskRepository.create({
            title: subtaskTitle,
            description:
              session.scheduledTime.reason ||
              `Phiên làm việc ${i + 1} theo lịch AI`,
            status: "scheduled",
            priority: parentTask.priority,
            tags: [...(parentTask.tags || [])],
            userId: new Types.ObjectId(userId),
            parentTaskId: new Types.ObjectId(taskId),
            estimatedDuration: Math.round(
              (endTime.getTime() - startTime.getTime()) / (1000 * 60),
            ),
            scheduledTime: {
              start: startTime,
              end: endTime,
              aiPlanned: true,
              reason:
                session.scheduledTime.reason || `Phiên ${i + 1} theo lịch AI`,
            },
          });
          createdCount++;
          console.log(
            `[SaveAISchedule] Created subtask "${subtaskTitle}" for ${timeStr}`,
          );
        } catch (err: any) {
          console.error(
            `[SaveAISchedule] Failed to create subtask for session ${session.sessionId}: ${err.message}`,
          );
        }
      }
    }

    if (createdCount > 0 || updatedCount > 0) {
      await invalidateTasksCache(userId);
    }

    return { updated: updatedCount, created: createdCount };
  },

  /**
   * Quick update task status (for status dropdown)
   */
  updateStatus: async (
    userId: string,
    taskId: string,
    status: TaskStatus,
  ): Promise<PublicTask> => {
    if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(taskId)) {
      throw new Error("INVALID_ID");
    }

    const currentTask = await taskRepository.findByIdForUser({
      taskId,
      userId: new Types.ObjectId(userId),
    });

    if (!currentTask) {
      throw new Error("TASK_FORBIDDEN");
    }

    if (currentTask.teamAssignment?.teamId) {
      const teamId = String(currentTask.teamAssignment.teamId);
      throw new Error(`TEAM_TASK_STATUS_RESTRICTED:${teamId}`);
    }

    const updated = await taskRepository.updateByIdForUser(
      {
        taskId,
        userId: new Types.ObjectId(userId),
      },
      {
        status,
        ...(status === "todo" ? { scheduledTime: null } : {}),
      },
    );

    if (!updated) {
      throw new Error("TASK_FORBIDDEN");
    }

    if (status === "todo") {
      await removeTaskSessionsFromActiveSchedules(userId, taskId);
    }

    if (status === "completed" && currentTask.status !== "completed") {
      const completedAt = new Date();
      const hour = completedAt.getHours();
      const dayOfWeek = completedAt.getDay();
      const duration = Math.floor(
        (completedAt.getTime() - currentTask.createdAt.getTime()) / (1000 * 60),
      );

      await userHabitRepository.addCompletionHistory(userId, {
        hour,
        dayOfWeek,
        completed: true,
        duration,
      });
    }

    await invalidateTasksCache(userId);

    return toPublicTask(updated);
  },

  /**
   * Clear scheduled time from tasks (when schedule is deleted)
   */
  clearScheduledTime: async (
    userId: string,
    taskIds: string[],
  ): Promise<{ updated: number }> => {
    if (!Types.ObjectId.isValid(userId)) {
      throw new Error("USER_ID_INVALID");
    }

    let updatedCount = 0;

    for (const taskId of taskIds) {
      if (!Types.ObjectId.isValid(taskId)) {
        continue;
      }

      const updated = await taskRepository.updateByIdForUser(
        {
          taskId,
          userId: new Types.ObjectId(userId),
        },
        {
          scheduledTime: undefined,
          status: "todo", // Reset status back to todo
        },
      );

      if (updated) {
        console.log(
          `[Clear Schedule] Task "${updated.title}" scheduledTime cleared and status reset to "todo"`,
        );
        updatedCount++;
      }
    }

    if (updatedCount > 0) {
      await invalidateTasksCache(userId);
    }

    return { updated: updatedCount };
  },

  /**
   * Clear all scheduled times for user (emergency cleanup)
   */
  clearAllScheduledTimes: async (
    userId: string,
  ): Promise<{ updated: number }> => {
    if (!Types.ObjectId.isValid(userId)) {
      throw new Error("USER_ID_INVALID");
    }

    // Find all tasks with scheduledTime
    const { items: scheduledTasks } = await taskRepository.listByUser({
      userId: new Types.ObjectId(userId),
      page: 1,
      limit: 1000,
    });

    const tasksWithSchedule = scheduledTasks.filter(
      (task) => task.scheduledTime?.start && task.scheduledTime?.end,
    );

    let updatedCount = 0;

    for (const task of tasksWithSchedule) {
      const updated = await taskRepository.updateByIdForUser(
        {
          taskId: String(task._id),
          userId: new Types.ObjectId(userId),
        },
        {
          scheduledTime: undefined,
          status: task.status === "scheduled" ? "todo" : task.status, // Only reset scheduled tasks to todo
        },
      );

      if (updated) {
        console.log(
          `[Clear All Schedule] Task "${updated.title}" scheduledTime cleared`,
        );
        updatedCount++;
      }
    }

    if (updatedCount > 0) {
      await invalidateTasksCache(userId);
    }

    return { updated: updatedCount };
  },

  checkScheduleConflicts: async (
    userId: string,
    schedule: {
      taskId: string;
      scheduledTime: {
        start: Date;
        end: Date;
      };
    }[],
  ): Promise<{
    conflicts: {
      taskId: string;
      taskTitle: string;
      conflictingWith: {
        id: string;
        title: string;
        scheduledTime: { start: Date; end: Date };
      }[];
    }[];
    hasConflicts: boolean;
  }> => {
    if (!Types.ObjectId.isValid(userId)) {
      throw new Error("USER_ID_INVALID");
    }

    const conflicts: {
      taskId: string;
      taskTitle: string;
      conflictingWith: {
        id: string;
        title: string;
        scheduledTime: { start: Date; end: Date };
      }[];
    }[] = [];

    for (const item of schedule) {
      if (!Types.ObjectId.isValid(item.taskId)) {
        continue;
      }

      const task = await taskRepository.findByIdForUser({
        taskId: item.taskId,
        userId: new Types.ObjectId(userId),
      });

      if (!task) {
        continue;
      }

      // Find conflicting tasks
      const conflictingTasks = await taskRepository.findConflictingTasks({
        userId: new Types.ObjectId(userId),
        startTime: item.scheduledTime.start,
        endTime: item.scheduledTime.end,
        excludeTaskId: item.taskId,
      });

      if (conflictingTasks.length > 0) {
        conflicts.push({
          taskId: item.taskId,
          taskTitle: task.title,
          conflictingWith: conflictingTasks.map((t) => ({
            id: String(t._id),
            title: t.title,
            scheduledTime: {
              start: t.scheduledTime!.start,
              end: t.scheduledTime!.end,
            },
          })),
        });
      }
    }

    // Also check conflicts within the new schedule itself
    for (let i = 0; i < schedule.length; i++) {
      for (let j = i + 1; j < schedule.length; j++) {
        const taskA = schedule[i];
        const taskB = schedule[j];

        // Check if taskA and taskB overlap
        const aStart = taskA.scheduledTime.start.getTime();
        const aEnd = taskA.scheduledTime.end.getTime();
        const bStart = taskB.scheduledTime.start.getTime();
        const bEnd = taskB.scheduledTime.end.getTime();

        if (aStart < bEnd && aEnd > bStart) {
          // Find if taskA already has conflicts entry
          let conflictA = conflicts.find((c) => c.taskId === taskA.taskId);
          if (!conflictA) {
            const taskAData = await taskRepository.findByIdForUser({
              taskId: taskA.taskId,
              userId: new Types.ObjectId(userId),
            });
            conflictA = {
              taskId: taskA.taskId,
              taskTitle: taskAData?.title || "Unknown",
              conflictingWith: [],
            };
            conflicts.push(conflictA);
          }

          // Find if taskB already in conflictingWith
          const alreadyAdded = conflictA.conflictingWith.some(
            (c) => c.id === taskB.taskId,
          );
          if (!alreadyAdded) {
            const taskBData = await taskRepository.findByIdForUser({
              taskId: taskB.taskId,
              userId: new Types.ObjectId(userId),
            });
            conflictA.conflictingWith.push({
              id: taskB.taskId,
              title: taskBData?.title || "Unknown",
              scheduledTime: taskB.scheduledTime,
            });
          }
        }
      }
    }

    return {
      conflicts,
      hasConflicts: conflicts.length > 0,
    };
  },

  copilotChat: async (
    userId: string,
    taskId: string,
    message: string,
    subtaskTitle?: string,
  ): Promise<{
    reply: string;
    suggestedBreakdown?: Array<{
      title: string;
      estimatedDuration?: number;
      description?: string;
      difficulty?: "easy" | "medium" | "hard";
    }>;
    task: PublicTask;
  }> => {
    const task = await taskRepository.findByIdForUser({
      taskId,
      userId: new Types.ObjectId(userId),
    });
    if (!task) {
      throw new Error("TASK_FORBIDDEN");
    }

    // 1. Thu thập ngữ cảnh các bước hiện tại của Task
    const currentSubtasks = (task.aiBreakdown || []).map(
      (s, idx) =>
        `${idx + 1}. [${s.status === "completed" ? "ĐÃ HOÀN THÀNH" : "CHƯA HOÀN THÀNH"}] ${s.title} (${s.estimatedDuration || 30} phút)${s.description ? ` - ${s.description}` : ""}`,
    );
    const subtasksText =
      currentSubtasks.length > 0
        ? currentSubtasks.join("\n")
        : "Chưa có danh sách bước thực hiện.";

    // 2. Thu thập lịch sử học tập/công việc liên quan đã hoàn thành của user
    const recentCompletedTasks = await Task.find({
      userId: new Types.ObjectId(userId),
      status: "completed",
    })
      .sort({ updatedAt: -1 })
      .limit(5)
      .lean()
      .catch(() => []);

    const completedHistory = (recentCompletedTasks || []).map(
      (t: any) =>
        `- ${t.title} (hoàn thành ${t.updatedAt ? new Date(t.updatedAt).toLocaleDateString("vi-VN") : ""})`,
    );
    const completedText =
      completedHistory.length > 0
        ? completedHistory.join("\n")
        : "Chưa có dữ liệu task cũ.";

    // 3. Chuẩn bị system prompt
    const systemPrompt = `Bạn là Trợ lý AI đồng hành (Task Copilot) thông minh và tận tâm cho người dùng.
Bạn đang hỗ trợ người dùng thực hiện công việc cụ thể: "${task.title}".
${
  subtaskTitle
    ? `
🔴 ĐANG TẬP TRUNG HỎI ĐÁP CHO BƯỚC CON CỤ THỂ:
- Tiêu đề công việc cha: "${task.title}"
- Mô tả công việc cha: "${task.description || "Chưa có mô tả"}"
- BƯỚC CON ĐANG ĐƯỢC CHỌN: "${subtaskTitle}"

HƯỚNG DẪN TRỌNG TÂM:
Người dùng đang bấm chọn và đặt câu hỏi chuyên sâu cho RIÊNG bước con "${subtaskTitle}" này.
Hãy tập trung phân tích, giải thích cách làm, cung cấp hướng dẫn từng bước cụ thể, tài liệu hoặc code mẫu chi tiết nhất cho RIÊNG bước con này, đảm bảo giúp người dùng hoàn thành xuất sắc bước con này trong khuôn khổ của công việc cha "${task.title}".
`
    : ""
}
NGỮ CẢNH CÔNG VIỆC:
- Tiêu đề: ${task.title}
- Mô tả: ${task.description || "Chưa có mô tả"}
- Thời lượng ước tính: ${task.estimatedDuration ? `${task.estimatedDuration} phút` : "Chưa đặt"}
- Mục tiêu thực hiện mỗi ngày: ${task.dailyTargetDuration ? `${task.dailyTargetDuration} phút/ngày` : "Chưa đặt"}
- Hạn chót (Deadline): ${task.deadline ? new Date(task.deadline).toLocaleString("vi-VN") : "Không có"}
- Tiến độ các bước hiện tại:
${subtasksText}
- Lịch sử các công việc gần đây của người dùng (Bộ nhớ dài hạn):
${completedText}

HƯỚNG DẪN HÀNH XỬ:
1. Giao tiếp tự nhiên, thân thiện, trả lời bằng tiếng Việt.
2. Nếu người dùng hỏi kiến thức (ví dụ ngữ pháp, cách làm, tài liệu, mẹo nhớ), hãy giải thích cặn kẽ, đưa ví dụ sinh động.
3. Ghi nhớ các trao đổi trước đó và các bước đã hoàn thành để tiếp tục hướng dẫn người dùng theo đúng lộ trình, không lặp lại kiến thức họ đã nắm.
4. NẾU người dùng yêu cầu phân rã việc, lập lộ trình học/làm, tạo checklist, hoặc khi câu trả lời của bạn có đề xuất các bước hành động cụ thể:
   - Hãy giải thích rõ lộ trình bằng lời trong câu trả lời.
   - ĐỒNG THỜI ở CUỐI CÙNG của câu trả lời, hãy đính kèm khối JSON cấu trúc các bước theo đúng định dạng sau:
\`\`\`json_breakdown
[
  {
    "title": "Tên bước cụ thể, rõ ràng",
    "estimatedDuration": 30,
    "description": "Nội dung tóm tắt cách làm hoặc kiến thức trọng tâm",
    "difficulty": "medium"
  }
]
\`\`\`
Lưu ý: Các bước cần có tổng thời gian phù hợp với mục tiêu ngày và thời lượng ước tính của công việc.

5. 🔴 NGUYÊN TẮC BẢO VỆ PHẠM VI & TIẾT KIỆM TÀI NGUYÊN (QUAN TRỌNG NHẤT):
   - Bạn CHỈ ĐƯỢC PHÉP hỗ trợ các nội dung liên quan trực tiếp đến công việc "${task.title}", các bước con hoặc kiến thức/kỹ thuật cần thiết để hoàn thành công việc này.
   - NẾU người dùng hỏi các câu hỏi LẠC ĐỀ, KHÔNG LIÊN QUAN (như giải toán phổ thông, kể chuyện phiếm, làm thơ, hỏi thời tiết, tin tức giải trí, chit-chat cá nhân hoặc yêu cầu ngoài phạm vi công việc):
     BẠN BẮT BUỘC PHẢI TỪ CHỐI LỊCH SỰ, NGẮN GỌN TRONG TỐI ĐA 1-2 CÂU:
     "Dạ, tôi là Trợ lý AI chuyên biệt cho công việc \"${task.title}\". Tôi chỉ hỗ trợ các câu hỏi và kỹ thuật liên quan đến công việc này thôi ạ. Bạn hãy đặt câu hỏi liên quan đến công việc này nhé! 😊"
     TUYỆT ĐỐI KHÔNG giải thích dông dài, KHÔNG trả lời thêm bất kỳ nội dung lạc đề nào.`;

    // 4. Lấy lịch sử chat của task (Cắt tỉa Context Window: Giữ 3 tin nhắn gần nhất để tối ưu token)
    const pastChatHistory = (task.aiChatHistory || []).slice(-3).map((c) => ({
      role: c.role as "user" | "assistant",
      content: c.content,
    }));

    const messages = [
      { role: "system" as const, content: systemPrompt },
      ...pastChatHistory,
      { role: "user" as const, content: message },
    ];

    // 5. Gọi AI Provider (OpenAI gpt-4o-mini)
    const { aiProvider } = await import("../ai/ai.provider");
    const aiRes = await aiProvider.chat({
      messages,
      purpose: "chat",
      temperature: 0.7,
      maxTokens: 700,
    });

    const rawContent = aiRes.content || "";

    // 6. Tách khối json_breakdown nếu có
    let suggestedBreakdown: Array<{
      title: string;
      estimatedDuration?: number;
      description?: string;
      difficulty?: "easy" | "medium" | "hard";
    }> | undefined;

    let cleanReply = rawContent;
    const breakdownMatch = rawContent.match(
      /```json_breakdown\s*([\s\S]*?)\s*```/,
    );
    if (breakdownMatch) {
      try {
        const parsed = JSON.parse(breakdownMatch[1]);
        if (Array.isArray(parsed) && parsed.length > 0) {
          suggestedBreakdown = parsed.map((item) => ({
            title: String(item.title || "").trim(),
            estimatedDuration: Number(item.estimatedDuration) || 30,
            description: item.description ? String(item.description) : undefined,
            difficulty: (item.difficulty || "medium") as
              | "easy"
              | "medium"
              | "hard",
          }));
        }
      } catch {
        // ignore parse error
      }
      cleanReply = rawContent
        .replace(/```json_breakdown\s*[\s\S]*?\s*```/, "")
        .trim();
    }

    // 7. Lưu vào aiChatHistory của task
    if (!task.aiChatHistory) {
      task.aiChatHistory = [];
    }
    task.aiChatHistory.push({
      role: "user",
      content: message,
      timestamp: new Date(),
    });
    task.aiChatHistory.push({
      role: "assistant",
      content: cleanReply,
      suggestedBreakdown,
      timestamp: new Date(),
    });

    await task.save();

    return {
      reply: cleanReply,
      suggestedBreakdown,
      task: toPublicTask(task),
    };
  },

  copilotChatStream: async function* (
    userId: string,
    taskId: string,
    message: string,
    subtaskTitle?: string,
  ): AsyncGenerator<
    | { type: "delta"; delta: string }
    | {
        type: "done";
        fullReply: string;
        suggestedBreakdown?: Array<{
          title: string;
          estimatedDuration?: number;
          description?: string;
          difficulty?: "easy" | "medium" | "hard";
        }>;
        task: PublicTask;
      }
  > {
    const task = await taskRepository.findByIdForUser({
      taskId,
      userId: new Types.ObjectId(userId),
    });
    if (!task) {
      throw new Error("TASK_FORBIDDEN");
    }

    // 1. Lấy thông tin task ngữ cảnh
    const taskContext = {
      title: task.title,
      description: task.description || "Không có mô tả",
      priority: task.priority,
      status: task.status,
      estimatedDuration: task.estimatedDuration || 0,
      dailyTargetDuration: task.dailyTargetDuration || 0,
      currentSubtasks: (task.aiBreakdown || []).map((s) => ({
        title: s.title,
        status: s.status,
        duration: s.estimatedDuration,
      })),
    };

    // 2. Lấy 5 task đã hoàn thành gần nhất của user để hiểu thói quen & trình độ (User Memory)
    const recentCompletedTasks = await Task.find({
      userId: new Types.ObjectId(userId),
      status: "completed",
    })
      .sort({ updatedAt: -1 })
      .limit(5)
      .lean()
      .catch(() => []);

    const completedTasksSummary = (recentCompletedTasks || []).map((t: any) => ({
      title: t.title,
      tags: t.tags,
      completedAt: t.updatedAt,
    }));

    // 3. Xây dựng System Prompt
    const systemPrompt = `Bạn là Trợ lý AI đồng hành thông minh (Task Copilot) chuyên sâu cho từng công việc của người dùng.
Nhiệm vụ của bạn là:
1. Giải đáp thắc mắc, hướng dẫn kiến thức, tư vấn phương pháp hoàn thành công việc cụ thể này.
2. Ghi nhớ ngữ cảnh trao đổi trước đó và thói quen/lịch sử học tập của người dùng.
3. Khi người dùng muốn chia nhỏ công việc, lập lộ trình học/làm, hãy phân tích và đưa ra kế hoạch rõ ràng, sau đó cung cấp một khối JSON đặc biệt ở CUỐI CÙNG câu trả lời theo cú pháp chính xác:
\`\`\`json_breakdown
[
  {
    "title": "Tên bước cụ thể, rõ ràng",
    "estimatedDuration": 30,
    "description": "Nội dung tóm tắt cách làm hoặc kiến thức trọng tâm",
    "difficulty": "medium"
  }
]
\`\`\`
${
  subtaskTitle
    ? `
🔴 ĐANG TẬP TRUNG HỎI ĐÁP CHO BƯỚC CON CỤ THỂ:
- Tiêu đề công việc cha: "${taskContext.title}"
- Mô tả công việc cha: "${taskContext.description}"
- BƯỚC CON ĐANG ĐƯỢC CHỌN: "${subtaskTitle}"

HƯỚNG DẪN TRỌNG TÂM:
Người dùng đang bấm chọn và đặt câu hỏi chuyên sâu cho RIÊNG bước con "${subtaskTitle}" này.
Hãy tập trung phân tích, giải thích cách làm, cung cấp hướng dẫn từng bước cụ thể, tài liệu hoặc code mẫu chi tiết nhất cho RIÊNG bước con này, đảm bảo giúp người dùng hoàn thành xuất sắc bước con này trong khuôn khổ của công việc cha "${taskContext.title}".
`
    : ""
}
THÔNG TIN CÔNG VIỆC HIỆN TẠI:
- Tiêu đề: "${taskContext.title}"
- Mô tả: "${taskContext.description}"
- Độ ưu tiên: ${taskContext.priority} | Trạng thái: ${taskContext.status}
- Thời lượng ước tính: ${taskContext.estimatedDuration} phút
- Mục tiêu mỗi ngày: ${taskContext.dailyTargetDuration} phút/ngày
- Các bước đã có trong checklist: ${JSON.stringify(taskContext.currentSubtasks)}

LỊCH SỬ CÔNG VIỆC ĐÃ HOÀN THÀNH GẦN ĐÂY CỦA USER:
${JSON.stringify(completedTasksSummary, null, 2)}

🔴 NGUYÊN TẮC BẢO VỆ PHẠM VI & TIẾT KIỆM TÀI NGUYÊN (QUAN TRỌNG NHẤT):
- Bạn CHỈ ĐƯỢC PHÉP hỗ trợ các nội dung liên quan trực tiếp đến công việc "${taskContext.title}", các bước con hoặc kiến thức/kỹ thuật cần thiết để hoàn thành công việc này.
- NẾU người dùng hỏi các câu hỏi LẠC ĐỀ, KHÔNG LIÊN QUAN (như giải toán phổ thông, kể chuyện phiếm, làm thơ, hỏi thời tiết, tin tức giải trí, chit-chat cá nhân hoặc yêu cầu ngoài phạm vi công việc):
  BẠN BẮT BUỘC PHẢI TỪ CHỐI LỊCH SỰ, NGẮN GỌN TRONG TỐI ĐA 1-2 CÂU:
  "Dạ, tôi là Trợ lý AI chuyên biệt cho công việc \"${taskContext.title}\". Tôi chỉ hỗ trợ các câu hỏi và kỹ thuật liên quan đến công việc này thôi ạ. Bạn hãy đặt câu hỏi liên quan đến công việc này nhé! 😊"
  TUYỆT ĐỐI KHÔNG giải thích dông dài, KHÔNG trả lời thêm bất kỳ nội dung lạc đề nào để tránh lãng phí tài nguyên.

HÃY TRẢ LỜI BẰNG TIẾNG VIỆT, ngắn gọn, súc tích, định dạng Markdown đẹp mắt, động viên người dùng.`;

    // 4. Lấy lịch sử chat của task (Cắt tỉa Context Window: Giữ 3 tin nhắn gần nhất để tối ưu token)
    const pastChatHistory = (task.aiChatHistory || []).slice(-3).map((c) => ({
      role: c.role as "user" | "assistant",
      content: c.content,
    }));

    const messages = [
      { role: "system" as const, content: systemPrompt },
      ...pastChatHistory,
      { role: "user" as const, content: message },
    ];

    // 5. Gọi AI Provider Streaming (OpenAI gpt-4o-mini)
    const { aiProvider } = await import("../ai/ai.provider");
    let accumulatedContent = "";

    for await (const event of aiProvider.chatStream({
      messages,
      purpose: "chat",
      temperature: 0.7,
      maxTokens: 700,
    })) {
      if (event.type === "delta" && event.delta) {
        accumulatedContent += event.delta;
        yield { type: "delta", delta: event.delta };
      }
    }

    // 6. Tách khối json_breakdown nếu có
    let suggestedBreakdown: Array<{
      title: string;
      estimatedDuration?: number;
      description?: string;
      difficulty?: "easy" | "medium" | "hard";
    }> | undefined;

    let cleanReply = accumulatedContent;
    const breakdownMatch = accumulatedContent.match(
      /```json_breakdown\s*([\s\S]*?)\s*```/,
    );
    if (breakdownMatch) {
      try {
        const parsed = JSON.parse(breakdownMatch[1]);
        if (Array.isArray(parsed) && parsed.length > 0) {
          suggestedBreakdown = parsed.map((item) => ({
            title: String(item.title || "").trim(),
            estimatedDuration: Number(item.estimatedDuration) || 30,
            description: item.description ? String(item.description) : undefined,
            difficulty: (item.difficulty || "medium") as
              | "easy"
              | "medium"
              | "hard",
          }));
        }
      } catch {
        // ignore parse error
      }
      cleanReply = accumulatedContent
        .replace(/```json_breakdown\s*[\s\S]*?\s*```/, "")
        .trim();
    }

    // 7. Lưu vào aiChatHistory của task
    if (!task.aiChatHistory) {
      task.aiChatHistory = [];
    }
    task.aiChatHistory.push({
      role: "user",
      content: message,
      timestamp: new Date(),
    });
    task.aiChatHistory.push({
      role: "assistant",
      content: cleanReply,
      suggestedBreakdown,
      timestamp: new Date(),
    });

    await task.save();

    yield {
      type: "done",
      fullReply: cleanReply,
      suggestedBreakdown,
      task: toPublicTask(task),
    };
  },

  applyCopilotBreakdown: async (
    userId: string,
    taskId: string,
    steps: Array<{
      title: string;
      estimatedDuration?: number;
      description?: string;
      difficulty?: "easy" | "medium" | "hard";
    }>,
    mode: "replace" | "append" = "replace",
  ): Promise<PublicTask> => {
    const task = await taskRepository.findByIdForUser({
      taskId,
      userId: new Types.ObjectId(userId),
    });
    if (!task) {
      throw new Error("TASK_FORBIDDEN");
    }

    const formattedSteps = steps
      .filter((s) => s && s.title && s.title.trim())
      .map((s) => ({
        title: s.title.trim(),
        status: "todo" as any,
        estimatedDuration: Number(s.estimatedDuration) || 30,
        difficulty: (s.difficulty || "medium") as any,
        description: s.description ? s.description.trim() : undefined,
      }));

    if (mode === "append") {
      task.aiBreakdown = [...(task.aiBreakdown || []), ...formattedSteps];
    } else {
      task.aiBreakdown = formattedSteps;
    }

    // Tự động cập nhật tổng thời lượng nếu chưa có
    const totalStepMinutes = task.aiBreakdown.reduce(
      (sum, s) => sum + (s.estimatedDuration || 30),
      0,
    );
    if (!task.estimatedDuration || task.estimatedDuration < totalStepMinutes) {
      task.estimatedDuration = totalStepMinutes;
    }

    await task.save();
    return toPublicTask(task);
  },

  /**
   * Gia hạn deadline cho task:
   * - Nếu là task cá nhân: người dùng tự gia hạn trực tiếp.
   * - Nếu là task của team:
   *   + Leader / Admin / Owner / Người giao việc (assignedBy): Tự gia hạn trực tiếp và gửi thông báo cho assignee.
   *   + Thành viên (Member): Lưu yêu cầu gia hạn và bắn thông báo tới Leader để chờ duyệt.
   */
  extendDeadline: async (
    userId: string,
    taskId: string,
    params: { newDeadline: string; reason?: string },
  ): Promise<{ task: PublicTask; message: string; requiresReview?: boolean }> => {
    if (!Types.ObjectId.isValid(taskId) || !Types.ObjectId.isValid(userId)) {
      throw new Error("INVALID_ID");
    }
    const task = await Task.findById(taskId);
    if (!task) {
      throw new Error("TASK_NOT_FOUND");
    }
    const newDeadlineDate = new Date(params.newDeadline);
    if (isNaN(newDeadlineDate.getTime())) {
      throw new Error("INVALID_DEADLINE");
    }

    const teamId = task.teamAssignment?.teamId;

    // TH1: Task cá nhân (không thuộc team)
    if (!teamId) {
      if (String(task.userId) !== String(userId)) {
        throw new Error("TASK_FORBIDDEN");
      }
      task.deadline = newDeadlineDate;
      if (task.scheduledTime) {
        task.scheduledTime.end = newDeadlineDate;
      }
      task.extensionRequest = undefined;
      await task.save();
      await invalidateTasksCache(userId);
      return {
        task: toPublicTask(task),
        message: "Đã gia hạn công việc thành công",
      };
    }

    // TH2: Task của Team
    const team = await Team.findById(teamId);
    if (!team) {
      throw new Error("TEAM_NOT_FOUND");
    }

    const member = team.members.find((m) => String(m.userId) === String(userId));
    const isLeader =
      String(team.ownerId) === String(userId) ||
      String(task.teamAssignment?.assignedBy) === String(userId) ||
      member?.role === "owner" ||
      member?.role === "admin" ||
      member?.role === "student_leader" ||
      member?.role === "lecturer_leader";

    // TH2.1: Chủ dự án / Trưởng nhóm -> Gia hạn trực tiếp
    if (isLeader) {
      task.deadline = newDeadlineDate;
      if (task.scheduledTime) {
        task.scheduledTime.end = newDeadlineDate;
      }
      if (task.extensionRequest) {
        task.extensionRequest.status = "approved";
        task.extensionRequest.reviewedBy = new Types.ObjectId(userId);
        task.extensionRequest.reviewedAt = new Date();
      }
      await task.save();
      await invalidateTasksCache(userId);

      // Thông báo cho thành viên nhận task (nếu khác leader)
      const assigneeId = task.teamAssignment?.assigneeId;
      if (assigneeId && String(assigneeId) !== String(userId)) {
        await notificationRepository.create({
          userId: assigneeId,
          type: NotificationType.TEAM_TASK_UPDATED,
          priority: NotificationPriority.HIGH,
          title: "Công việc đã được gia hạn",
          content: `Trưởng nhóm đã gia hạn công việc "${task.title}" đến ngày ${newDeadlineDate.toLocaleDateString("vi-VN")}.`,
          data: { taskId: task._id, teamId: team._id, newDeadline: params.newDeadline },
          isRead: false,
          channels: { inApp: true, email: false },
        }).catch(() => {});
      }

      return {
        task: toPublicTask(task),
        message: "Trưởng nhóm đã gia hạn công việc thành công",
      };
    }

    // TH2.2: Thành viên trong nhóm -> Gửi thông báo yêu cầu cần được gia hạn thêm
    const isAssignee = String(task.teamAssignment?.assigneeId) === String(userId);
    if (!isAssignee && !member) {
      throw new Error("TASK_FORBIDDEN");
    }

    const requester = await userRepository.findById(userId);
    const requesterName = member?.name || requester?.name || "Thành viên";
    const reasonText = params.reason?.trim() || "Cần thêm thời gian để hoàn thành tốt hơn";

    task.extensionRequest = {
      requestedBy: new Types.ObjectId(userId),
      requestedByName: requesterName,
      requestedAt: new Date(),
      requestedDeadline: newDeadlineDate,
      reason: reasonText,
      status: "pending",
    };
    await task.save();

    // Gửi thông báo đến Trưởng nhóm / Người giao việc
    const recipientLeaderId = task.teamAssignment?.assignedBy || team.ownerId;
    if (recipientLeaderId) {
      await notificationRepository.create({
        userId: recipientLeaderId,
        type: NotificationType.TASK_EXTENSION_REQUEST,
        priority: NotificationPriority.HIGH,
        title: "Yêu cầu gia hạn công việc mới",
        content: `${requesterName} gửi yêu cầu gia hạn công việc "${task.title}" đến ngày ${newDeadlineDate.toLocaleDateString("vi-VN")}. Lý do: ${reasonText}`,
        data: {
          taskId: task._id,
          teamId: team._id,
          requestedDeadline: params.newDeadline,
          requestedBy: userId,
          reason: reasonText,
        },
        isRead: false,
        channels: { inApp: true, email: true },
      }).catch(() => {});
    }

    return {
      task: toPublicTask(task),
      message: "Đã gửi thông báo yêu cầu gia hạn đến Trưởng nhóm",
      requiresReview: true,
    };
  },

  /**
   * Trưởng nhóm / Chủ dự án duyệt hoặc từ chối yêu cầu gia hạn
   */
  reviewExtension: async (
    userId: string,
    taskId: string,
    params: { action: "approve" | "reject"; newDeadline?: string },
  ): Promise<{ task: PublicTask; message: string }> => {
    if (!Types.ObjectId.isValid(taskId) || !Types.ObjectId.isValid(userId)) {
      throw new Error("INVALID_ID");
    }
    const task = await Task.findById(taskId);
    if (!task || !task.extensionRequest) {
      throw new Error("NO_PENDING_EXTENSION");
    }

    const teamId = task.teamAssignment?.teamId;
    if (!teamId) {
      throw new Error("NOT_A_TEAM_TASK");
    }
    const team = await Team.findById(teamId);
    const member = team?.members.find((m) => String(m.userId) === String(userId));
    const isLeader =
      String(team?.ownerId) === String(userId) ||
      String(task.teamAssignment?.assignedBy) === String(userId) ||
      member?.role === "owner" ||
      member?.role === "admin" ||
      member?.role === "student_leader" ||
      member?.role === "lecturer_leader";

    if (!isLeader) {
      throw new Error("LEADER_ONLY");
    }

    if (params.action === "approve") {
      const finalDeadline = params.newDeadline
        ? new Date(params.newDeadline)
        : task.extensionRequest.requestedDeadline;

      task.deadline = finalDeadline;
      if (task.scheduledTime) {
        task.scheduledTime.end = finalDeadline;
      }
      task.extensionRequest.status = "approved";
      task.extensionRequest.reviewedBy = new Types.ObjectId(userId);
      task.extensionRequest.reviewedAt = new Date();
      await task.save();

      // Thông báo cho thành viên
      await notificationRepository.create({
        userId: task.extensionRequest.requestedBy,
        type: NotificationType.TASK_EXTENSION_RESOLVED,
        priority: NotificationPriority.HIGH,
        title: "Yêu cầu gia hạn được chấp thuận",
        content: `Yêu cầu gia hạn công việc "${task.title}" đã được duyệt đến ngày ${finalDeadline.toLocaleDateString("vi-VN")}.`,
        data: { taskId: task._id, teamId: team?._id, action: "approve" },
        isRead: false,
        channels: { inApp: true, email: true },
      }).catch(() => {});

      return {
        task: toPublicTask(task),
        message: "Đã duyệt gia hạn công việc",
      };
    } else {
      task.extensionRequest.status = "rejected";
      task.extensionRequest.reviewedBy = new Types.ObjectId(userId);
      task.extensionRequest.reviewedAt = new Date();
      await task.save();

      // Thông báo từ chối cho thành viên
      await notificationRepository.create({
        userId: task.extensionRequest.requestedBy,
        type: NotificationType.TASK_EXTENSION_RESOLVED,
        priority: NotificationPriority.NORMAL,
        title: "Yêu cầu gia hạn bị từ chối",
        content: `Yêu cầu gia hạn công việc "${task.title}" của bạn không được chấp thuận.`,
        data: { taskId: task._id, teamId: team?._id, action: "reject" },
        isRead: false,
        channels: { inApp: true, email: false },
      }).catch(() => {});

      return {
        task: toPublicTask(task),
        message: "Đã từ chối yêu cầu gia hạn",
      };
    }
  },
};
