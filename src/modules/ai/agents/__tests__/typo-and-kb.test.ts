import { routeChatMessage } from "../agent-router";
import { detectUserLanguage } from "../../ai-intent";
import {
  cleanTypoAndSlang,
  isWithinEditDistanceOne,
  kbRetriever,
  normalizeKbText,
} from "../kb-retriever.service";

describe("AI Agent Typo/Slang Resilience & Chat Schedule KB", () => {
  beforeAll(() => {
    process.env.AI_EMBEDDING_DISABLED = "true";
    process.env.AI_SKIP_REDIS = "true";
    kbRetriever.clearCache();
  });

  test("cleanTypoAndSlang normalizes stutters, teencode, weekdays, and common typos", () => {
    expect(cleanTypoAndSlang(normalizeKbText("ththu 5 tu 17h-18h"))).toBe(
      "thu 5 tu 17h-18h",
    );
    expect(
      cleanTypoAndSlang(normalizeKbText("chih sua lih trong khug chat dc ko")),
    ).toBe("chinh sua lich trong khung chat duoc khong");
    expect(cleanTypoAndSlang(normalizeKbText("t6 k di lm dc"))).toBe(
      "thu 6 khong di lam duoc",
    );
  });

  test("isWithinEditDistanceOne catches 1-char typos and adjacent transpositions", () => {
    expect(isWithinEditDistanceOne("calender", "calendar")).toBe(true);
    expect(isWithinEditDistanceOne("spritn", "sprint")).toBe(true);
    expect(isWithinEditDistanceOne("chih", "chinh")).toBe(true);
    expect(isWithinEditDistanceOne("kanban", "kaban")).toBe(true);
    expect(isWithinEditDistanceOne("calendar", "tasks")).toBe(false);
  });

  test("routes typo/slang calendar commands accurately to CALENDAR_TASK", () => {
    const r1 = routeChatMessage({
      message: "ththu 5 tu 17h-18h toi muon di kham thay tap gym",
    });
    expect(r1.route).toBe("CALENDAR_TASK");

    const r2 = routeChatMessage({
      message: "t6 cty cho ngi lm",
    });
    expect(r2.route).toBe("CALENDAR_TASK");

    const r3 = routeChatMessage({
      message: "xpe lih hoc tieng anh 3 buoi/tuan 20h-22h",
    });
    expect(r3.route).toBe("CALENDAR_TASK");
  });

  test("routes noisy/indirect chat-scheduling how-to questions to APP_GUIDE", () => {
    const r1 = routeChatMessage({
      message: "chih sua lih trong khug chat dc ko",
    });
    expect(r1.route).toBe("APP_GUIDE");
    expect(r1.kbModule).toBe("chat-and-profile");

    const r2 = routeChatMessage({
      message: "lỡ bận đột xuất t6 k đi lm đc thì báo bot sửa sao",
    });
    expect(r2.route).toBe("APP_GUIDE");
    expect(r2.kbModule).toBe("chat-and-profile");

    const r3 = routeChatMessage({
      message: "xich lep trong chat ntn",
    });
    expect(r3.route).toBe("APP_GUIDE");
    expect(r3.kbModule).toBe("chat-and-profile");

    const r4 = routeChatMessage({
      message: "gan nhm vao gio di lm kieu j",
    });
    expect(r4.route).toBe("APP_GUIDE");
    expect(r4.kbModule).toBe("calendar");

    // Ensure "bớt trì hoãn" does NOT false-match "bot"
    const r5 = routeChatMessage({
      message: "Làm sao để bớt trì hoãn khi làm việc tại nhà?",
    });
    expect(r5.route).toBe("GENERAL_CHAT");
  });

  test("KB chunks have clean routes without backticks and cover chat add/edit schedule", async () => {
    const { results: editRes } = await kbRetriever.searchKbHybrid(
      "chih sua doi gio huy lih trong khug chat ntn",
      { topK: 4 },
    );
    expect(editRes.length).toBeGreaterThan(0);
    expect(
      editRes.some((r) =>
        r.chunk.title.toLowerCase().includes("chỉnh sửa"),
      ),
    ).toBe(true);

    const { results: addRes } = await kbRetriever.searchKbHybrid(
      "thme lih tao cv truc tiep trong caht",
      { topK: 4 },
    );
    expect(addRes.length).toBeGreaterThan(0);
    expect(
      addRes.some((r) =>
        r.chunk.title.toLowerCase().includes("thêm lịch"),
      ),
    ).toBe(true);

    // Every chunk route must start with "/" and contain NO backticks or commas
    for (const r of [...editRes, ...addRes]) {
      expect(r.chunk.route.startsWith("/")).toBe(true);
      expect(r.chunk.route.includes("`")).toBe(false);
      expect(r.chunk.route.includes(",")).toBe(false);
    }
  });

  test("detectUserLanguage recognizes accent-free Vietnamese teencode as 'vi' and clear English as 'en'", () => {
    expect(detectUserLanguage("chih sua lih trong khug chat dc ko")).toBe("vi");
    expect(
      detectUserLanguage("ththu 5 tu 17h-18h toi muon di kham thay vi tap gym"),
    ).toBe("vi");
    expect(detectUserLanguage("sua lich chat?")).toBe("vi");
    expect(detectUserLanguage("How do I schedule my tasks tomorrow?")).toBe(
      "en",
    );
  });
});
