import { Types } from "mongoose";
import {
  aiProvider,
  type AiChatMessage,
  type AiToolDefinition,
} from "../ai.provider";
import type { Lang } from "../ai-intent";
import { aiGuardrailService } from "./ai-guardrails.service";
import {
  cleanTypoAndSlang,
  kbRetriever,
  normalizeKbText,
  type KbModule,
  type KbSearchResult,
} from "./kb-retriever.service";
import { Task } from "../../task/task.model";
import { Team } from "../../team/team.model";
import { DailyRoutine } from "../../routine/routine.model";
import { routineService } from "../../routine/routine.service";
import { aiCalendarContextService } from "../ai-calendar-context.service";

export interface AgentCitation {
  id: string;
  title: string;
  module: KbModule;
  route: string;
  file: string;
  score: number;
  snippet?: string;
}

export interface AgentTraceStep {
  tool: string;
  label: string;
  summary: string;
  status: "ok" | "error";
}

export interface AgentTrace {
  agentName: string;
  route: string;
  retrievalMode?: string;
  sources: AgentCitation[];
  steps: AgentTraceStep[];
}

export interface SystemAgentParams {
  userId: string;
  message: string;
  userLang: Lang;
  currentPage?: string;
  historyForAI: { role: "user" | "assistant"; content: string }[];
  model?: string;
  maxTokens?: number;
}

export interface SystemAgentResult {
  content: string;
  model?: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
  tasksCreated: number;
  agentTrace: AgentTrace;
  guardrailFlags?: string[];
}

export const toCitations = (results: KbSearchResult[]): AgentCitation[] =>
  results.map((r) => ({
    id: r.chunk.id,
    title: r.chunk.title,
    module: r.chunk.module,
    route: r.chunk.route,
    file: r.chunk.file,
    score: Number(r.score.toFixed(4)),
    snippet: r.chunk.content.slice(0, 180),
  }));

const SYSTEM_AGENT_TOOLS: AiToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "search_system_docs",
      description:
        "Tra cứu Kho Tài Liệu Hệ Thống TaskMind (bao gồm tài liệu chuẩn và tài liệu người dùng mới nạp) bằng Hybrid RAG.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Câu truy vấn tìm kiếm trong tài liệu hệ thống.",
          },
          module: {
            type: "string",
            enum: [
              "tasks",
              "calendar",
              "teams",
              "notifications",
              "chat-and-profile",
              "system",
            ],
            description: "Phân mục tài liệu (tùy chọn).",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_my_tasks",
      description:
        "Đọc danh sách công việc thật hiện có của người dùng (có thể lọc quá hạn hoặc trạng thái).",
      parameters: {
        type: "object",
        properties: {
          onlyOverdue: {
            type: "boolean",
            description: "true nếu chỉ lấy các công việc đang quá hạn.",
          },
          limit: {
            type: "number",
            description: "Số lượng tối đa (mặc định 12).",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_my_teams_and_routines",
      description:
        "Đọc danh sách các Nhóm người dùng tham gia và các khung giờ hàng ngày (Daily Routines) cùng các nhóm đã gắn (linkedTeamIds).",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "schedule_team_sprint",
      description:
        "Chạy thuật toán Weekly Sprint Load Balancing để xếp đều các công việc nhóm còn hạn vào khung giờ hàng ngày (ví dụ: 'đi làm') trong tuần.",
      parameters: {
        type: "object",
        properties: {
          routineTitle: {
            type: "string",
            description: "Tên khung giờ hàng ngày (vd: 'đi làm'). Bỏ trống sẽ tự chọn routine đã gắn nhóm.",
          },
          weekStartDate: {
            type: "string",
            description: "Ngày Thứ 2 của tuần dạng YYYY-MM-DD (tùy chọn).",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_task",
      description:
        "Tạo một công việc mới thật vào hệ thống cho người dùng khi người dùng yêu cầu tạo việc.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Tiêu đề công việc." },
          estimatedDuration: {
            type: "number",
            description: "Thời lượng dự kiến (phút, mặc định 60).",
          },
          priority: {
            type: "string",
            enum: ["low", "medium", "high", "urgent"],
          },
          deadline: {
            type: "string",
            description: "ISO 8601 hạn chót (tùy chọn).",
          },
        },
        required: ["title"],
      },
    },
  },
];

// ── Server-side tool execution helpers ───────────────────────────────────

async function execListMyTasks(
  userId: string,
  args: { onlyOverdue?: boolean; limit?: number } = {},
) {
  const userObjectId = new Types.ObjectId(userId);
  const now = new Date();
  const limit = Math.min(20, Math.max(1, Number(args.limit) || 12));
  const rawTasks = await Task.find({
    isArchived: { $ne: true },
    status: { $nin: ["completed", "cancelled"] },
    $or: [
      { userId: userObjectId },
      { "teamAssignment.assigneeId": userObjectId },
    ],
  })
    .select(
      "_id title status priority deadline estimatedDuration scheduledTime teamAssignment",
    )
    .sort({ deadline: 1, createdAt: -1 })
    .limit(40)
    .lean();

  const mapped = rawTasks.map((t: any) => {
    const isOverdue = Boolean(
      t.deadline && new Date(t.deadline).getTime() < now.getTime(),
    );
    return {
      id: String(t._id),
      title: t.title,
      status: t.status,
      priority: t.priority || "medium",
      deadline: t.deadline
        ? new Date(t.deadline).toISOString().slice(0, 16).replace("T", " ")
        : null,
      estimatedDuration: t.estimatedDuration || null,
      isOverdue,
      isTeamTask: Boolean(t.teamAssignment?.teamId),
      scheduled: Boolean(t.scheduledTime?.start),
    };
  });

  const overdueCount = mapped.filter((t) => t.isOverdue).length;
  const filtered = args.onlyOverdue
    ? mapped.filter((t) => t.isOverdue).slice(0, limit)
    : mapped.slice(0, limit);

  return {
    totalActive: mapped.length,
    overdueCount,
    items: filtered,
  };
}

async function execListTeamsAndRoutines(userId: string) {
  const userObjectId = new Types.ObjectId(userId);
  const [teams, routines] = await Promise.all([
    Team.find({
      isArchived: { $ne: true },
      "members.userId": userObjectId,
    })
      .select("_id name description")
      .lean(),
    DailyRoutine.find({ userId: userObjectId, isActive: true })
      .sort({ startTime: 1 })
      .lean(),
  ]);

  const teamNameMap = new Map(teams.map((t: any) => [String(t._id), t.name]));

  return {
    teams: teams.map((t: any) => ({
      id: String(t._id),
      name: t.name,
      description: t.description || "",
    })),
    routines: routines.map((r: any) => ({
      id: String(r._id),
      title: r.title,
      time: `${r.startTime} - ${r.endTime}`,
      daysOfWeek: r.daysOfWeek,
      allowTaskOverlap: Boolean(r.allowTaskOverlap),
      linkedTeams: (r.linkedTeamIds || []).map((id: any) => ({
        id: String(id),
        name: teamNameMap.get(String(id)) || String(id),
      })),
    })),
  };
}

async function execScheduleTeamSprint(
  userId: string,
  args: { routineTitle?: string; weekStartDate?: string } = {},
) {
  const userObjectId = new Types.ObjectId(userId);
  const routines = await DailyRoutine.find({
    userId: userObjectId,
    isActive: true,
  }).lean();

  const titleHint = normalizeKbText(args.routineTitle || "");
  let target = routines.find((r: any) => {
    const hasTeams = Array.isArray(r.linkedTeamIds) && r.linkedTeamIds.length > 0;
    if (!titleHint) return hasTeams;
    return normalizeKbText(r.title).includes(titleHint);
  });
  if (!target) {
    target = routines.find(
      (r: any) => Array.isArray(r.linkedTeamIds) && r.linkedTeamIds.length > 0,
    );
  }
  if (!target) {
    return {
      ok: false,
      message:
        "Chưa có khung giờ hàng ngày nào được gắn Nhóm (linkedTeamIds). Hãy vào trang Lịch (/calendar), bấm vào khung giờ 'đi làm' và chọn nhóm muốn gắn trước.",
    };
  }

  const res = await routineService.scheduleTeamTasksInRoutine(
    userId,
    String(target._id),
    { weekStartDate: args.weekStartDate },
  );
  return {
    ok: true,
    routineTitle: target.title,
    ...res,
  };
}

// ── Intent detectors for proactive pre-grounding (works on Gemini too!) ──

const NEEDS_TASKS_RE =
  /\b(cong viec|task|viec nao|viec cua toi|qua han|overdue|deadline|han chot|hom nay lam gi|sap den han|tien do|con bao nhieu viec|can lam gi)\b/i;

const NEEDS_TEAMS_ROUTINES_RE =
  /\b(nhom|team|di lam|routine|khung gio|lich hang ngay|sprint|gan nhom)\b/i;

const WANTS_RUN_SPRINT_RE =
  /\b(xep deu|chay sprint|phan bo deu|sap xep viec nhom|xep viec nhom)\b/i;

const NEEDS_FREE_BUSY_RE =
  /\b(lich ranh|lich ban|trong khi nao|ranh khi nao|tuan nay ban|xem lich)\b/i;

const mergeCitations = (
  existing: AgentCitation[],
  incoming: AgentCitation[],
): AgentCitation[] => {
  const map = new Map<string, AgentCitation>();
  for (const c of existing) map.set(c.id, c);
  for (const c of incoming) {
    if (!map.has(c.id) || (map.get(c.id)!.score < c.score)) {
      map.set(c.id, c);
    }
  }
  return Array.from(map.values()).sort((a, b) => b.score - a.score).slice(0, 5);
};

export const systemAgent = {
  run: async (params: SystemAgentParams): Promise<SystemAgentResult> => {
    const quota = await aiGuardrailService.checkDailyQuota(params.userId);
    if (!quota.allowed) {
      throw new Error("AI_DAILY_QUOTA_EXCEEDED");
    }

    const normalized = cleanTypoAndSlang(normalizeKbText(params.message));
    const steps: AgentTraceStep[] = [];
    let sources: AgentCitation[] = [];
    let tasksCreated = 0;
    const preContextBlocks: string[] = [];

    // 1. Auto-RAG: Luôn kiểm tra Kho Tài Liệu Hệ Thống (built-in + custom docs user mới nạp)
    const kbSearch = await kbRetriever.searchKbHybrid(params.message, {
      topK: 4,
      userId: params.userId,
    });
    if (kbSearch.results.length > 0) {
      sources = mergeCitations(sources, toCitations(kbSearch.results));
      steps.push({
        tool: "search_system_docs",
        label: "Tra cứu tài liệu hệ thống",
        summary: `Tìm thấy ${kbSearch.results.length} đoạn tài liệu (${kbSearch.mode})`,
        status: "ok",
      });
      const kbText = kbSearch.results
        .map(
          (r, idx) =>
            `[Nguồn ${idx + 1}: ${r.chunk.title} | route ${r.chunk.route} | file ${r.chunk.file}]\n${r.chunk.content}`,
        )
        .join("\n\n");
      preContextBlocks.push(`=== TÀI LIỆU HỆ THỐNG (Knowledge Base) ===\n${kbText}`);
    }

    // 2. Proactive Tool Execution dựa trên dữ liệu thật của user (hoạt động kể cả khi fallback Gemini)
    if (NEEDS_TASKS_RE.test(normalized)) {
      try {
        const onlyOverdue =
          /\b(qua han|overdue)\b/i.test(normalized) &&
          !/\b(tat ca|toan bo|sap den han)\b/i.test(normalized);
        const taskData = await execListMyTasks(params.userId, {
          onlyOverdue,
          limit: 12,
        });
        steps.push({
          tool: "list_my_tasks",
          label: "Đọc danh sách công việc",
          summary: `${taskData.totalActive} việc đang mở (${taskData.overdueCount} quá hạn)`,
          status: "ok",
        });
        preContextBlocks.push(
          `=== DỮ LIỆU CÔNG VIỆC THẬT CỦA NGƯỜI DÙNG ===\n${JSON.stringify(taskData)}`,
        );
      } catch {
        steps.push({
          tool: "list_my_tasks",
          label: "Đọc danh sách công việc",
          summary: "Không tải được danh sách công việc",
          status: "error",
        });
      }
    }

    if (NEEDS_TEAMS_ROUTINES_RE.test(normalized)) {
      try {
        const trData = await execListTeamsAndRoutines(params.userId);
        steps.push({
          tool: "list_my_teams_and_routines",
          label: "Kiểm tra Nhóm & Khung giờ hàng ngày",
          summary: `${trData.teams.length} nhóm · ${trData.routines.length} khung giờ`,
          status: "ok",
        });
        preContextBlocks.push(
          `=== NHÓM & KHUNG GIỜ HÀNG NGÀY (ROUTINES) ===\n${JSON.stringify(trData)}`,
        );
      } catch {
        steps.push({
          tool: "list_my_teams_and_routines",
          label: "Kiểm tra Nhóm & Khung giờ hàng ngày",
          summary: "Không tải được thông tin nhóm/routine",
          status: "error",
        });
      }
    }

    if (WANTS_RUN_SPRINT_RE.test(normalized)) {
      try {
        const sprintRes = await execScheduleTeamSprint(params.userId);
        steps.push({
          tool: "schedule_team_sprint",
          label: "Chạy xếp đều Sprint tuần",
          summary: sprintRes.ok
            ? `Đã xếp ${(sprintRes as any).scheduled?.length ?? 0} việc vào "${(sprintRes as any).routineTitle}"`
            : "Chưa gắn nhóm vào khung giờ",
          status: sprintRes.ok ? "ok" : "error",
        });
        if (sprintRes.ok && ((sprintRes as any).scheduled?.length ?? 0) > 0) {
          tasksCreated += (sprintRes as any).scheduled.length;
        }
        preContextBlocks.push(
          `=== KẾT QUẢ XẾP ĐỀU SPRINT TUẦN ===\n${JSON.stringify(sprintRes)}`,
        );
      } catch {
        steps.push({
          tool: "schedule_team_sprint",
          label: "Chạy xếp đều Sprint tuần",
          summary: "Lỗi khi chạy Sprint tuần",
          status: "error",
        });
      }
    }

    if (NEEDS_FREE_BUSY_RE.test(normalized)) {
      try {
        const calCtx = await aiCalendarContextService.getAIOrchestratorContext(
          params.userId,
        );
        if (calCtx) {
          steps.push({
            tool: "get_free_busy_report",
            label: "Đọc lịch bận/rảnh 7 ngày",
            summary: "Đã nạp ngữ cảnh lịch 7 ngày tới",
            status: "ok",
          });
          preContextBlocks.push(`=== LỊCH 7 NGÀY TỚI ===\n${calCtx}`);
        }
      } catch {
        // silent
      }
    }

    // 3. Build Grounded Agent System Prompt
    const replyLang = params.userLang === "en" ? "English" : "Vietnamese";
    const systemPrompt = `Bạn là **TaskMind AI Agent** — trợ lý hệ thống thông minh có khả năng tra cứu Kho Tài Liệu Hệ Thống (RAG) và thực thi công cụ trên dữ liệu thật của người dùng.
Ngôn ngữ trả lời: ${replyLang}.
Trang hiện tại của người dùng: ${params.currentPage || "/chat"}.

NGUYÊN TẮC BẮT BUỘC CỦA SYSTEM AGENT:
1. **Trung thực tuyệt đối với tài liệu hệ thống**: Khi trả lời câu hỏi về cách dùng, tính năng, thuật toán hoặc quy định trong tài liệu — CHỈ trả lời dựa trên phần TÀI LIỆU HỆ THỐNG bên dưới (hoặc kết quả tool \`search_system_docs\`). Tuyệt đối KHÔNG bịa nút bấm, route hay tính năng không tồn tại.
2. **Dựa trên dữ liệu thật**: Khi phân tích công việc, quá hạn, nhóm hay khung giờ — dùng chính xác số liệu từ kết quả công cụ bên dưới; nếu danh sách trống thì nói rõ là trống.
3. **Hướng dẫn hành động rõ ràng**: Trình bày ngắn gọn bằng gạch đầu dòng/bước đánh số, in đậm tên nút bấm, và chèn link Markdown nội bộ đúng route (ví dụ: [Mở trang Công việc](/tasks), [Mở trang Lịch](/calendar), [Mở trang Nhóm](/teams), [Mở trang Thông báo](/notifications), [Mở Hồ sơ](/profile)).
4. **Chịu lỗi chính tả, nói lái, thiếu dấu, viết tắt, hỏi thiếu hoặc viết thừa**: Tự hiểu đúng ý định người dùng dù họ gõ sai chính tả ('ththu 5', 'chih sua lih', 'xpe lich'), teencode ('ko', 'dc', 'ntn', 'kieu j', 't6'), đảo chữ/nói lái hay kể lan man nhiều chi tiết thừa; KHÔNG chê hay bắt bẻ chính tả. Nếu thiếu thông tin cốt lõi (ví dụ ngày/giờ cần tạo việc), trả lời phần đã hiểu rồi hỏi thêm tối đa 1–2 ý ngắn gọn.
5. **Khi không có trong tài liệu**: Nói rõ tài liệu hệ thống hiện chưa đề cập mục này (Quản trị viên có thể cập nhật thêm vào Kho Tài Liệu Hệ Thống để Agent học).

${preContextBlocks.length > 0 ? preContextBlocks.join("\n\n") : "(Chưa có dữ liệu công cụ nạp sẵn — hãy gọi tool phù hợp nếu cần tra cứu tài liệu hoặc dữ liệu người dùng.)"}`;

    const messages: AiChatMessage[] = [
      { role: "system", content: systemPrompt },
      ...params.historyForAI.map(
        (m) => ({ role: m.role, content: m.content }) as AiChatMessage,
      ),
      { role: "user", content: params.message },
    ];

    // 4. ReAct Tool-Calling Loop (ưu tiên chatWithTools; tự fallback sang chat nếu provider là Gemini)
    let finalRes: {
      content: string;
      model?: string;
      usage?: {
        promptTokens?: number;
        completionTokens?: number;
        totalTokens?: number;
      };
    } = { content: "" };

    try {
      const MAX_LOOPS = 3;
      for (let loop = 0; loop < MAX_LOOPS; loop++) {
        const res = await aiProvider.chatWithTools({
          purpose: "chat",
          messages,
          tools: SYSTEM_AGENT_TOOLS,
          toolChoice: "auto",
          model: params.model,
          temperature: 0.25,
          maxTokens: params.maxTokens ?? 900,
        });

        if (!res.toolCalls || res.toolCalls.length === 0) {
          finalRes = res;
          break;
        }

        // Push assistant tool_calls turn
        messages.push({
          role: "assistant",
          content: res.content || "",
          tool_calls: res.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: tc.arguments },
          })),
        });

        // Execute each requested tool server-side
        for (const tc of res.toolCalls) {
          let parsedArgs: any = {};
          try {
            parsedArgs = tc.arguments ? JSON.parse(tc.arguments) : {};
          } catch {
            parsedArgs = {};
          }

          let toolOutput: unknown = {};
          try {
            if (tc.name === "search_system_docs") {
              const found = await kbRetriever.searchKbHybrid(
                String(parsedArgs.query || params.message),
                {
                  module: parsedArgs.module as KbModule | undefined,
                  topK: 4,
                  userId: params.userId,
                },
              );
              sources = mergeCitations(sources, toCitations(found.results));
              steps.push({
                tool: "search_system_docs",
                label: `Tra cứu tài liệu: "${String(parsedArgs.query || "").slice(0, 40)}"`,
                summary: `${found.results.length} đoạn khớp (${found.mode})`,
                status: "ok",
              });
              toolOutput = found.results.map((r) => ({
                title: r.chunk.title,
                route: r.chunk.route,
                module: r.chunk.module,
                content: r.chunk.content,
              }));
            } else if (tc.name === "list_my_tasks") {
              const data = await execListMyTasks(params.userId, parsedArgs);
              steps.push({
                tool: "list_my_tasks",
                label: "Đọc danh sách công việc",
                summary: `${data.totalActive} việc (${data.overdueCount} quá hạn)`,
                status: "ok",
              });
              toolOutput = data;
            } else if (tc.name === "list_my_teams_and_routines") {
              const data = await execListTeamsAndRoutines(params.userId);
              steps.push({
                tool: "list_my_teams_and_routines",
                label: "Kiểm tra Nhóm & Khung giờ",
                summary: `${data.teams.length} nhóm · ${data.routines.length} khung giờ`,
                status: "ok",
              });
              toolOutput = data;
            } else if (tc.name === "schedule_team_sprint") {
              const data = await execScheduleTeamSprint(
                params.userId,
                parsedArgs,
              );
              if (data.ok && ((data as any).scheduled?.length ?? 0) > 0) {
                tasksCreated += (data as any).scheduled.length;
              }
              steps.push({
                tool: "schedule_team_sprint",
                label: "Xếp đều Sprint tuần",
                summary: data.ok
                  ? `Đã xếp ${(data as any).scheduled?.length ?? 0} công việc`
                  : "Chưa có khung giờ gắn nhóm",
                status: data.ok ? "ok" : "error",
              });
              toolOutput = data;
            } else if (tc.name === "create_task") {
              const title = String(parsedArgs.title || "").trim();
              if (!title) throw new Error("TITLE_REQUIRED");
              const created = await Task.create({
                userId: new Types.ObjectId(params.userId),
                title,
                priority: parsedArgs.priority || "medium",
                estimatedDuration: Number(parsedArgs.estimatedDuration) || 60,
                deadline: parsedArgs.deadline
                  ? new Date(parsedArgs.deadline)
                  : undefined,
                status: "todo",
              });
              tasksCreated += 1;
              steps.push({
                tool: "create_task",
                label: `Tạo công việc "${title}"`,
                summary: "Đã lưu vào hệ thống",
                status: "ok",
              });
              toolOutput = {
                ok: true,
                id: String(created._id),
                title: created.title,
              };
            } else {
              toolOutput = { error: `Unknown tool: ${tc.name}` };
            }
          } catch (err: any) {
            steps.push({
              tool: tc.name,
              label: `Thực thi ${tc.name}`,
              summary: err?.message || "Lỗi thực thi công cụ",
              status: "error",
            });
            toolOutput = { error: err?.message || "TOOL_FAILED" };
          }

          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify(toolOutput),
          });
        }
      }

      if (!finalRes.content) {
        finalRes = await aiProvider.chat({
          purpose: "chat",
          messages,
          model: params.model,
          temperature: 0.25,
          maxTokens: params.maxTokens ?? 900,
        });
      }
    } catch {
      // Fallback sạch sang aiProvider.chat (ví dụ Gemini 2.5 Flash khi OpenAI/Groq hết hạn mức)
      finalRes = await aiProvider.chat({
        purpose: "chat",
        messages: messages.filter(
          (m) => m.role === "system" || m.role === "user" || (m.role === "assistant" && m.content),
        ),
        model: params.model,
        temperature: 0.25,
        maxTokens: params.maxTokens ?? 900,
      });
    }

    const sanitized = aiGuardrailService.validateAndSanitizeOutput(
      finalRes.content || "",
      { validateInternalRoutes: true },
    );

    return {
      content: sanitized.content,
      model: finalRes.model,
      usage: finalRes.usage,
      tasksCreated,
      guardrailFlags: sanitized.flags,
      agentTrace: {
        agentName: "TaskMind System Agent",
        route: "SYSTEM_AGENT",
        retrievalMode: kbSearch.mode,
        sources,
        steps,
      },
    };
  },
};
