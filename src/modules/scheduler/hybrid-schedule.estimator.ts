import { Types } from "mongoose";
import { createHash } from "crypto";
import { aiProvider } from "../ai/ai.provider";
import { taskRepository } from "../task/task.repository";
import { extractJson } from "../ai/ai-utils";
import { getRedis } from "../../services/redis.service";
import { Team } from "../team/team.model";
import {
  getIndustry,
  getLevelMultiplier,
  LEVELS,
  getPosition,
} from "../catalog/catalog.data";
import {
  AssigneeProfile,
  EstimationMethod,
  PersonalizationInsight,
  TaskEstimationMeta,
  clamp,
  isValidDateValue,
  roundToNearest5,
  toLocalDateStr,
} from "./hybrid-schedule.types";

const HISTORY_ADJUSTMENT_WEIGHT = 0.35;
const HISTORY_MIN_MULTIPLIER = 0.85;
const HISTORY_MAX_MULTIPLIER = 1.2;

const INDUSTRY_COMPLEX_KEYWORDS: Record<string, RegExp> = {
  it_software:
    /design|implement|refactor|research|architecture|optimize|integration|migrate|deploy|testing|security|analysis|database|api|microservice|scalability/,
  marketing:
    /campaign|branding|funnel|ab testing|performance ads|insight|positioning|kpi|strategy|influencer/,
  design:
    /wireframe|prototype|user flow|design system|accessibility|interaction|usability|visual identity|journey/,
  finance:
    /forecast|audit|compliance|reconciliation|cash flow|budgeting|risk model|tax|financial model/,
  sales:
    /pipeline|negotiation|proposal|enterprise deal|quarterly target|territory plan|upsell|cross-sell/,
  hr: /org design|competency framework|performance review|retention plan|workforce planning|policy design/,
  education:
    /curriculum|assessment rubric|learning outcome|research methodology|accreditation|thesis|pedagogy/,
  healthcare:
    /clinical protocol|diagnostic|treatment plan|compliance|patient safety|evidence review|triage/,
  engineering:
    /structural analysis|simulation|cad|quality assurance|safety standard|integration test|commissioning/,
  content_media:
    /editorial plan|storyboard|long-form|fact-check|content strategy|series production|media plan/,
  legal:
    /contract review|litigation|compliance|legal research|due diligence|regulatory|dispute resolution/,
};

const INDUSTRY_SIMPLE_KEYWORDS: Record<string, RegExp> = {
  it_software: /fix|update|change|rename|remove|delete|add|config|setup/,
  marketing:
    /caption|post|hashtag|asset resize|brief update|report export|schedule post/,
  design: /resize|export|color tweak|font change|crop|minor edit/,
  finance: /data entry|invoice update|voucher|statement upload|format sheet/,
  sales: /follow up|lead import|crm update|meeting note|quote update/,
  hr: /cv screening|interview note|attendance update|policy reminder/,
  education: /slide update|quiz upload|assignment post|class note/,
  healthcare: /appointment update|record update|form submit|follow up call/,
  engineering: /drawing update|material list|site note|checklist update/,
  content_media: /proofread|thumbnail change|caption edit|publish update/,
  legal: /document format|clause update|template fill|filing update/,
};

const MANUAL_INTENSIVE_INDUSTRIES = new Set<string>([
  "construction",
  "manufacturing",
  "logistics",
  "retail_store",
  "food_service",
  "agriculture",
  "beauty",
  "driver",
]);

function estimationCacheKey(
  userId: string,
  taskTitle: string,
  deadline: string | null,
  description: string,
): string {
  const raw = `${userId}|${taskTitle}|${deadline ?? ""}|${description}`;
  return `est:${createHash("sha256").update(raw).digest("hex").slice(0, 24)}`;
}

async function getCachedEstimation(
  key: string,
): Promise<{ difficulty: string; multiplier: number } | null> {
  try {
    const redis = getRedis();
    const raw = await redis.get(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function setCachedEstimation(
  key: string,
  data: { difficulty: string; multiplier: number },
): Promise<void> {
  try {
    const redis = getRedis();
    await redis.set(key, JSON.stringify(data), "EX", 86400); // 24h TTL
  } catch {
    // silently fail
  }
}

export function getKeywordMultiplier(
  text: string,
  industryCode?: string,
): number {
  const genericComplex =
    /design|implement|refactor|research|architecture|optimize|integration|migrate|deploy|testing|security|analysis/;
  const genericSimple =
    /fix|update|change|rename|remove|delete|add|config|setup/;

  const industryComplex = industryCode
    ? INDUSTRY_COMPLEX_KEYWORDS[industryCode]
    : undefined;
  const industrySimple = industryCode
    ? INDUSTRY_SIMPLE_KEYWORDS[industryCode]
    : undefined;

  if (industryComplex?.test(text) || genericComplex.test(text)) return 1.15;
  if (industrySimple?.test(text) || genericSimple.test(text)) return 0.85;
  return 1.0;
}

export function getAiEraMultiplier(industryCode?: string): number {
  if (industryCode && MANUAL_INTENSIVE_INDUSTRIES.has(industryCode)) return 1.0;
  const raw = Number(process.env.AI_ERA_KNOWLEDGE_FACTOR);
  if (Number.isFinite(raw) && raw >= 0.3 && raw <= 1.0) return raw;
  return 0.6;
}

async function getPersonalizationInsight(
  assigneeId?: string,
): Promise<PersonalizationInsight | null> {
  if (!assigneeId || !Types.ObjectId.isValid(assigneeId)) return null;

  try {
    const history = await taskRepository.listByUser({
      userId: new Types.ObjectId(assigneeId),
      status: "completed",
      page: 1,
      limit: 50,
    });

    const completedTasks = [...history.items]
      .filter(
        (t: any) =>
          Number(t.estimatedDuration) > 0 &&
          t.createdAt &&
          t.updatedAt &&
          !t.isArchived,
      )
      .sort(
        (a: any, b: any) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      );

    const ratios: number[] = [];
    for (const t of completedTasks) {
      const estimated = Number(t.estimatedDuration || 0);
      if (estimated < 30) continue;

      const actualMinutes = Math.max(
        5,
        Math.floor(
          (new Date(t.updatedAt).getTime() - new Date(t.createdAt).getTime()) /
            (1000 * 60),
        ),
      );

      const ratio = clamp(actualMinutes / estimated, 0.6, 1.8);
      ratios.push(ratio);
      if (ratios.length >= 10) break;
    }

    if (ratios.length < 5) return null;

    const avgRatio = ratios.reduce((sum, r) => sum + r, 0) / ratios.length;
    const multiplier = clamp(
      1 + (avgRatio - 1) * HISTORY_ADJUSTMENT_WEIGHT,
      HISTORY_MIN_MULTIPLIER,
      HISTORY_MAX_MULTIPLIER,
    );

    return {
      multiplier,
      sampleSize: ratios.length,
      avgRatio: parseFloat(avgRatio.toFixed(2)),
    };
  } catch (err: any) {
    console.warn(
      `[Estimation] personalization insight failed: ${err?.message || err}`,
    );
    return null;
  }
}

async function resolveAssigneeProfile(task: any): Promise<AssigneeProfile> {
  const teamId = task?.teamAssignment?.teamId;
  const assigneeId = task?.teamAssignment?.assigneeId;
  if (!teamId || !assigneeId) {
    return { levelMultiplier: 1.0 };
  }

  try {
    const team = await Team.findById(teamId).lean<any>().exec();
    if (!team) return { levelMultiplier: 1.0 };

    const member = (team.members || []).find(
      (m: any) => String(m.userId) === String(assigneeId),
    );
    if (!member) return { levelMultiplier: 1.0 };

    const industry = getIndustry(team.industry);
    const position = getPosition(team.industry, member.position);
    const levelInfo = member.level
      ? LEVELS[member.level as keyof typeof LEVELS]
      : undefined;

    return {
      teamType: team.teamType,
      industryCode: team.industry,
      industryLabel: industry?.label,
      positionCode: member.position,
      positionLabel: position?.label,
      levelCode: member.level,
      levelLabel: levelInfo?.label,
      levelMultiplier: getLevelMultiplier(member.level),
    };
  } catch (err: any) {
    console.warn(
      `[Estimation] resolveAssigneeProfile failed: ${err?.message || err}`,
    );
    return { levelMultiplier: 1.0 };
  }
}

async function aiEstimateDifficulty(
  task: any,
  userId: string,
  profile?: AssigneeProfile,
): Promise<{
  difficulty: "easy" | "medium" | "hard";
  multiplier: number;
} | null> {
  const title = String(task.title ?? "");
  const description = String(task.description ?? "");
  if (!title && !description) return null;

  const deadlineStr = task.deadline
    ? new Date(task.deadline).toISOString().split("T")[0]
    : null;
  const profileKey = profile
    ? `${profile.industryCode ?? ""}|${profile.positionCode ?? ""}|${profile.levelCode ?? ""}`
    : "";
  const cacheKey = estimationCacheKey(
    userId,
    title,
    deadlineStr,
    `${description}||${profileKey}`,
  );

  const cached = await getCachedEstimation(cacheKey);
  if (cached) {
    return cached as {
      difficulty: "easy" | "medium" | "hard";
      multiplier: number;
    };
  }

  try {
    const profileLines: string[] = [];
    if (profile?.industryLabel)
      profileLines.push(`Ngành nghề: ${profile.industryLabel}`);
    if (profile?.positionLabel)
      profileLines.push(`Vị trí người thực hiện: ${profile.positionLabel}`);
    if (profile?.levelLabel)
      profileLines.push(`Level người thực hiện: ${profile.levelLabel}`);

    const prompt = `Phân tích độ phức tạp công việc này, có cân nhắc vai trò người thực hiện (nếu có), và trả về JSON duy nhất.

Tiêu đề: ${title}
${description ? `Mô tả: ${description}` : ""}
${task.priority ? `Ưu tiên: ${task.priority}` : ""}
${deadlineStr ? `Deadline: ${deadlineStr}` : ""}
${profileLines.join("\n")}

Bối cảnh THỜI ĐẠI AI (bắt buộc áp dụng khi ước lượng):
- Người làm có công cụ AI (Cursor, Copilot, ChatGPT, Gemini) hỗ trợ viết code, soạn thảo, phân tích, viết test, tối ưu, nghiên cứu.
- Rất nhiều bước trước đây tốn nhiều giờ nay chỉ còn 20-60 phút.
- KHÔNG ước lượng theo thời gian thời đại chưa có AI.

Hướng dẫn phân loại:
- "easy": công việc đơn giản / quen thuộc / AI làm hộ gần hết, thường ≤ 45 phút.
- "medium": công việc tiêu chuẩn, cần tập trung nhưng AI hỗ trợ tốt, thường 45-120 phút.
- "hard": thật sự phức tạp (research chuyên sâu, tích hợp nhiều hệ thống, rủi ro cao), thường 2-4 giờ.
- KHÔNG nhân thêm theo level ở đây (level sẽ được hệ thống nhân ngoài), chỉ đánh giá độ khó nội tại trong thời đại AI.

Trả về JSON (KHÔNG kèm text khác):
{"difficulty":"easy|medium|hard","multiplier":0.7|1.0|1.25,"reasoning":"lý do ngắn"}`;

    const result = await Promise.race([
      aiProvider.chat({
        messages: [
          {
            role: "system",
            content:
              "You are a task complexity analyzer. Output valid JSON only. No markdown.",
          },
          { role: "user", content: prompt },
        ],
        temperature: 0.2,
        maxTokens: 200,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("AI_TIMEOUT")), 5000),
      ),
    ]);

    const parsed = JSON.parse(extractJson(result.content || "{}"));
    const difficulty = (
      ["easy", "medium", "hard"].includes(parsed.difficulty)
        ? parsed.difficulty
        : "medium"
    ) as "easy" | "medium" | "hard";
    const multiplierMap: Record<string, number> = {
      easy: 0.7,
      medium: 1.0,
      hard: 1.25,
    };
    const multiplier = multiplierMap[difficulty] ?? 1.0;

    const estimation = { difficulty, multiplier };
    await setCachedEstimation(cacheKey, estimation);
    return estimation;
  } catch (err: any) {
    console.warn(
      `[Estimation] AI difficulty analysis failed for "${title}": ${err.message}`,
    );
    return null;
  }
}

export async function ensureTaskPlanningInputsWithMeta(
  task: any,
  plannerStartDate: Date,
  userId: string,
): Promise<TaskEstimationMeta | null> {
  const taskId = String(task._id);
  const estimatedFields: string[] = [];
  let method: EstimationMethod = "user";
  let confidence = 1.0;
  let heuristicDuration: number | undefined;
  let aiDifficulty: "easy" | "medium" | "hard" | undefined;
  let aiMultiplier: number | undefined;
  let baseEstimateValue: number | undefined;
  let priorityMultiplierValue: number | undefined;
  let keywordMultiplierValue: number | undefined;
  let levelMultiplierValue: number | undefined;
  let historyMultiplierValue: number | undefined;

  if (
    task.estimatedDuration != null &&
    task.dailyTargetDuration != null &&
    task.dailyTargetMin != null
  ) {
    return null;
  }

  const startSource =
    task?.startAt ?? task?.teamAssignment?.startAt ?? plannerStartDate;
  const startAt = isValidDateValue(startSource)
    ? new Date(startSource)
    : new Date(plannerStartDate);

  const deadlineSource = task?.deadline;
  const fallbackDeadline = new Date(startAt);
  fallbackDeadline.setDate(fallbackDeadline.getDate() + 7);
  const deadline = isValidDateValue(deadlineSource)
    ? new Date(deadlineSource)
    : fallbackDeadline;

  const startDateOnly = new Date(`${toLocalDateStr(startAt)}T00:00:00`);
  const deadlineDateOnly = new Date(`${toLocalDateStr(deadline)}T00:00:00`);
  const daysUntilDeadline = Math.max(
    1,
    Math.floor(
      (deadlineDateOnly.getTime() - startDateOnly.getTime()) /
        (1000 * 60 * 60 * 24),
    ) + 1,
  );

  const assigneeProfile = await resolveAssigneeProfile(task);
  const assigneeIdForHistory = task?.teamAssignment?.assigneeId
    ? String(task.teamAssignment.assigneeId)
    : undefined;
  const personalizationInsight =
    await getPersonalizationInsight(assigneeIdForHistory);

  if (task.estimatedDuration == null) {
    const baseEstimate = clamp(
      roundToNearest5(45 + 95 * Math.log2(Math.max(1, daysUntilDeadline))),
      45,
      540,
    );
    baseEstimateValue = baseEstimate;

    const priority = String(task.priority ?? "medium").toLowerCase();
    const priorityMultiplier =
      priority === "urgent" ? 1.3 : priority === "high" ? 1.2 : 1;
    priorityMultiplierValue = priorityMultiplier;

    const text =
      `${String(task.title ?? "")} ${String(task.description ?? "")}`.toLowerCase();
    const keywordMultiplier = getKeywordMultiplier(
      text,
      assigneeProfile.industryCode,
    );
    keywordMultiplierValue = keywordMultiplier;

    heuristicDuration = clamp(
      roundToNearest5(baseEstimate * priorityMultiplier * keywordMultiplier),
      60,
      1440,
    );

    const aiResult = await aiEstimateDifficulty(task, userId, assigneeProfile);
    let preLevelDuration: number;
    if (aiResult) {
      aiDifficulty = aiResult.difficulty;
      aiMultiplier = aiResult.multiplier;
      const aiAdjusted = heuristicDuration * aiResult.multiplier;
      preLevelDuration = aiAdjusted * 0.6 + heuristicDuration * 0.4;
      method = "hybrid";
      confidence = aiResult.difficulty === "medium" ? 0.7 : 0.8;
    } else {
      preLevelDuration = heuristicDuration;
      method = "heuristic";
      confidence = 0.5;
    }

    const levelMultiplier = assigneeProfile.levelMultiplier || 1.0;
    levelMultiplierValue = levelMultiplier;
    const personalizationMultiplier = personalizationInsight?.multiplier ?? 1.0;
    historyMultiplierValue = personalizationMultiplier;
    const aiEraMultiplier = getAiEraMultiplier(assigneeProfile.industryCode);

    const finalDuration =
      preLevelDuration *
      levelMultiplier *
      personalizationMultiplier *
      aiEraMultiplier;

    task.estimatedDuration = clamp(roundToNearest5(finalDuration), 30, 1440);
    estimatedFields.push("estimatedDuration");
  }

  if (task.dailyTargetDuration == null) {
    const estDuration = Math.max(30, Number(task.estimatedDuration ?? 120));
    const isTeamTask = !!task.teamAssignment;
    const hasHardDeadline = isValidDateValue(deadlineSource);

    if (isTeamTask && hasHardDeadline) {
      const effectiveDays = Math.max(1, Math.floor(daysUntilDeadline * 0.8));
      const rawTarget = estDuration / effectiveDays;
      task.dailyTargetDuration = clamp(roundToNearest5(rawTarget), 60, 480);
    } else {
      task.dailyTargetDuration = clamp(
        roundToNearest5(estDuration / daysUntilDeadline),
        30,
        240,
      );
    }
    estimatedFields.push("dailyTargetDuration");
  }

  if (task.dailyTargetMin == null) {
    const isTeamTask = !!task.teamAssignment;
    const minRatio = isTeamTask ? 0.7 : 0.5;
    task.dailyTargetMin = Math.max(
      15,
      roundToNearest5(Number(task.dailyTargetDuration ?? 60) * minRatio),
    );
    estimatedFields.push("dailyTargetMin");
  }

  const now = new Date();
  if (deadline < now) {
    confidence = Math.min(confidence, 0.3);
  }
  if (!isValidDateValue(deadlineSource)) {
    confidence = Math.min(confidence, 0.4);
  }

  return {
    taskId,
    method,
    confidence: parseFloat(confidence.toFixed(2)),
    estimatedFields,
    heuristicDuration,
    aiDifficulty,
    aiMultiplier,
    factors: {
      baseEstimate: baseEstimateValue,
      priorityMultiplier: priorityMultiplierValue,
      keywordMultiplier: keywordMultiplierValue,
      levelMultiplier: levelMultiplierValue,
      historyMultiplier: historyMultiplierValue,
    },
    finalDuration: task.estimatedDuration,
    finalDailyTarget: task.dailyTargetDuration,
    finalDailyMin: task.dailyTargetMin,
  };
}
