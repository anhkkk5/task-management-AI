import crypto from "crypto";
import fs from "fs";
import path from "path";
import mongoose, { Types } from "mongoose";
import { cosineSimilarity, embeddingService } from "./embedding.service";
import { AiKbDoc } from "./kb-doc.model";

export type KbModule =
  | "tasks"
  | "calendar"
  | "teams"
  | "notifications"
  | "chat-and-profile"
  | "system";

export interface KbChunk {
  id: string;
  module: KbModule;
  file: string;
  route: string;
  title: string;
  content: string;
  normalizedTitle: string;
  titleTokens: string[];
  contentTokens: string[];
}

export interface KbSearchResult {
  chunk: KbChunk;
  score: number;
}

const VALID_MODULES: Record<string, KbModule> = {
  tasks: "tasks",
  calendar: "calendar",
  teams: "teams",
  notifications: "notifications",
  "chat-and-profile": "chat-and-profile",
  "system-architecture": "system",
  system: "system",
};

const SYNONYM_EXPANSIONS: Array<{ pattern: RegExp; extra: string }> = [
  { pattern: /\bcv\b/g, extra: "cong viec task" },
  { pattern: /\bdl\b/g, extra: "deadline han chot" },
  { pattern: /\btb\b/g, extra: "thong bao notification" },
  {
    pattern: /\b(thoi quen|lich lap|routine|routines)\b/g,
    extra: "lich hang ngay daily routines",
  },
  {
    pattern: /\b(chia nho|tach nho|breakdown)\b/g,
    extra: "ai breakdown subtask",
  },
  { pattern: /\b(nhom|team)\b/g, extra: "team nhom" },
  { pattern: /\b(tam an|hoan|snooze)\b/g, extra: "snooze tam an" },
  {
    pattern: /\b(ho so|profile|habits)\b/g,
    extra: "profile user habits ho so ca nhan thoi quen lam viec",
  },
  {
    pattern: /\b(toi uu lich|xep lich)\b/g,
    extra: "ai toi uu lich calendar",
  },
  {
    pattern: /\b(khong lam phien|quiet)\b/g,
    extra: "quiet hours khong lam phien",
  },
  { pattern: /\b(gia han)\b/g, extra: "gia han han chot deadline" },
  { pattern: /\bmk\b/g, extra: "mat khau password" },
  { pattern: /\btk\b/g, extra: "tai khoan profile" },
  { pattern: /\btv\b/g, extra: "thanh vien member" },
  { pattern: /\bls\b/g, extra: "lich su" },
  { pattern: /\b(nhac|bao thuc)\b/g, extra: "thong bao nhac nho notification" },
  { pattern: /\b(ko|kh)\b/g, extra: "khong" },
  { pattern: /\bdc\b/g, extra: "duoc" },
  { pattern: /\b(loi|bug|lag)\b/g, extra: "bao loi su co ho tro" },
  {
    pattern: /\b(quyen|role|admin)\b/g,
    extra: "truong nhom phan quyen thanh vien",
  },
  { pattern: /\b(de xuat|goi y)\b/g, extra: "ai toi uu lich goi y" },
  {
    pattern: /\b(sprint|chia deu|xep deu|di lam|gan nhom)\b/g,
    extra: "gan nhieu nhom khung gio di lam sprint tuan routine calendar",
  },
  {
    pattern: /\b(them nhanh|quick add|1 dong|1 click)\b/g,
    extra: "quick add them nhanh 1 dong tao xep lich tasks",
  },
  {
    pattern: /\b(mcp|rag|agent|kien truc|thuat toan|edf|hybrid)\b/g,
    extra: "kien truc he thong taskmind ai agent hybrid rag mcp",
  },
  {
    pattern:
      /\b(trong chat|khung chat|them lich|sua lich|chinh sua lich|doi lich|huy lich|xich lep|sua linh|doi gio)\b/g,
    extra:
      "them lich chinh sua doi gio huy lich truc tiep trong khung chat ai tao cong viec the dieu chinh lich",
  },
];

const TYPO_SLANG_RULES: Array<{ pattern: RegExp; replacement: string }> = [
  // Repeated Vietnamese digraph stutters (e.g. "ththu" -> "thu", "nhnhom" -> "nhom")
  { pattern: /\b(th|ch|nh|ng|tr|ph|kh|gh)\1/g, replacement: "$1" },
  // 3+ repeated letters (e.g. "lichhh" -> "lich", "suaaa" -> "sua")
  { pattern: /([a-z])\1{2,}/g, replacement: "$1" },
  // Glued weekday / shorthand dates
  { pattern: /\bthu([2-7])\b/g, replacement: "thu $1" },
  { pattern: /\bt([2-7])\b/g, replacement: "thu $1" },
  { pattern: /\bcn\b/g, replacement: "chu nhat" },
  { pattern: /\b(hnay|hmnay)\b/g, replacement: "hom nay" },
  { pattern: /\b(nmai|ngmai|ngy mai)\b/g, replacement: "ngay mai" },
  // Teencode & Vietnamese chat shorthand
  { pattern: /\b(ntn|nhtn)\b/g, replacement: "nhu the nao" },
  { pattern: /\b(kieu j|kieu gi|lam ntn|lm sao|sao vay|sao nhi)\b/g, replacement: "lam sao" },
  { pattern: /\b(dc|dk|duocj|dcj)\b/g, replacement: "duoc" },
  { pattern: /\b(ko|kh|hok|hong|khog|khng|k0|k)\b/g, replacement: "khong" },
  { pattern: /\blm\b/g, replacement: "lam" },
  { pattern: /\bvs\b/g, replacement: "voi" },
  { pattern: /\b(hdsd|hdan|huongdan)\b/g, replacement: "huong dan" },
  { pattern: /\bj\b/g, replacement: "gi" },
  // Common fast-typing domain typos & spoonerisms ("nói lái")
  { pattern: /\b(ththu|thhu|tthu|thuu)\b/g, replacement: "thu" },
  { pattern: /\b(lih|lic|lihc|lcih|lichh|lichj|linh)\b/g, replacement: "lich" },
  { pattern: /\b(xpe|xepp|sep|xich)\b/g, replacement: "xep" },
  { pattern: /\b(lep)\b/g, replacement: "lich" },
  { pattern: /\b(chih|chnh|chinhh)\b/g, replacement: "chinh" },
  { pattern: /\b(suaa|sura)\b/g, replacement: "sua" },
  { pattern: /\b(thme|themm)\b/g, replacement: "them" },
  { pattern: /\b(nhm|nhmo|nohm|nhomm)\b/g, replacement: "nhom" },
  { pattern: /\b(khug|khungg)\b/g, replacement: "khung" },
  { pattern: /\b(caht|chta|chatt)\b/g, replacement: "chat" },
  { pattern: /\b(cviec|viecj|veic|viecc)\b/g, replacement: "cong viec" },
  { pattern: /\b(taks|tsak|taskk)\b/g, replacement: "task" },
  { pattern: /\b(huyy|hyu)\b/g, replacement: "huy" },
  { pattern: /\b(rahn|rnah|ranhh)\b/g, replacement: "ranh" },
  { pattern: /\b(ngih|ngi)\b/g, replacement: "nghi" },
  { pattern: /\b(calender|caledar|calendr)\b/g, replacement: "calendar" },
  { pattern: /\b(routien|rountine|rotine)\b/g, replacement: "routine" },
  { pattern: /\b(spritn|srpint)\b/g, replacement: "sprint" },
  { pattern: /\b(kaban|kanbn)\b/g, replacement: "kanban" },
  { pattern: /\b(noti|thongbao|thog bao)\b/g, replacement: "thong bao" },
];

export const normalizeKbText = (text: string): string =>
  text
    .toLowerCase()
    .replace(/đ/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9:/\s_-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export const cleanTypoAndSlang = (normalizedText: string): string => {
  let out = normalizedText;
  for (const rule of TYPO_SLANG_RULES) {
    out = out.replace(rule.pattern, rule.replacement);
  }
  return out.replace(/\s+/g, " ").trim();
};

/**
 * Fast Damerau-Levenshtein distance <= 1 check (1 insert/delete/replace or
 * 1 adjacent transposition) so unseen typos still match KB tokens.
 */
export const isWithinEditDistanceOne = (a: string, b: string): boolean => {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;

  if (la === lb) {
    let diff1 = -1;
    let diff2 = -1;
    for (let i = 0; i < la; i++) {
      if (a[i] !== b[i]) {
        if (diff1 === -1) diff1 = i;
        else if (diff2 === -1) diff2 = i;
        else return false;
      }
    }
    if (diff2 === -1) return true; // 1 substitution
    // Adjacent transposition (e.g. "chih" vs "chinh" is len diff, "spritn" vs "sprint")
    return diff2 === diff1 + 1 && a[diff1] === b[diff2] && a[diff2] === b[diff1];
  }

  // Insertion / deletion (length diff === 1)
  const shorter = la < lb ? a : b;
  const longer = la < lb ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i++;
      j++;
    } else if (!skipped) {
      skipped = true;
      j++;
    } else {
      return false;
    }
  }
  return true;
};

const tokenize = (normalizedText: string): string[] =>
  normalizedText
    .split(/[\s:/_-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

const expandQueryTokens = (query: string): { normalized: string; tokens: string[] } => {
  const normalized = cleanTypoAndSlang(normalizeKbText(query));
  const extras: string[] = [];
  for (const rule of SYNONYM_EXPANSIONS) {
    if (rule.pattern.test(normalized)) {
      extras.push(rule.extra);
    }
    rule.pattern.lastIndex = 0;
  }
  const expanded = extras.length ? `${normalized} ${extras.join(" ")}` : normalized;
  return {
    normalized,
    tokens: Array.from(new Set(tokenize(expanded))),
  };
};

const sanitizeKbRoute = (rawRoute: string | undefined, fallback: string): string => {
  const cleaned = String(rawRoute || "")
    .replace(/`/g, "")
    .split(/[,|]/)[0]
    .trim();
  return cleaned.startsWith("/") ? cleaned : fallback;
};

const inferSectionRoute = (
  body: string,
  fileRawRoute: string | undefined,
  fallback: string,
): string => {
  const defaultRoute = sanitizeKbRoute(fileRawRoute, fallback);
  // If a KB file spans multiple pages (e.g. "/chat, /profile, /guide"), pick the
  // first internal route referenced inside this section so citations jump accurately.
  if (fileRawRoute && fileRawRoute.includes(",")) {
    const linkMatch = body.match(
      /\]\((\/(?:tasks|calendar|teams|notifications|chat|profile|guide|admin))\)/,
    );
    if (linkMatch?.[1]) return linkMatch[1];
  }
  return defaultRoute;
};

const resolveKbDir = (): string | null => {
  const candidates = [
    path.resolve(__dirname, "../kb"),
    path.resolve(process.cwd(), "src/modules/ai/kb"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return null;
};

let cachedChunks: KbChunk[] | null = null;
let cachedDocFreq: Map<string, number> = new Map();
let cachedAvgContentLen = 1;

const loadKbIndex = (): KbChunk[] => {
  if (cachedChunks) return cachedChunks;

  const kbDir = resolveKbDir();
  if (!kbDir) {
    cachedChunks = [];
    return cachedChunks;
  }

  const files = fs
    .readdirSync(kbDir)
    .filter((f) => f.endsWith(".md"))
    .sort();

  const chunks: KbChunk[] = [];
  for (const file of files) {
    const baseName = file.replace(/\.md$/i, "");
    const kbModule: KbModule = VALID_MODULES[baseName] ?? "chat-and-profile";
    const raw = fs.readFileSync(path.join(kbDir, file), "utf8");

    const routeMatch = raw.match(/^Route:\s*(.+)$/m);
    const rawFileRoute = routeMatch ? routeMatch[1].trim() : undefined;
    const fallbackRoute = `/${kbModule === "chat-and-profile" ? "chat" : kbModule === "system" ? "guide" : kbModule}`;

    const sections = raw.split(/\n##\s+/);
    // Skip preamble before the first ## section
    for (let i = 1; i < sections.length; i++) {
      const sec = sections[i];
      const nlIdx = sec.indexOf("\n");
      const title = (nlIdx === -1 ? sec : sec.slice(0, nlIdx)).trim();
      const body = (nlIdx === -1 ? "" : sec.slice(nlIdx + 1)).trim();
      if (!title || !body) continue;

      const route = inferSectionRoute(body, rawFileRoute, fallbackRoute);
      const normalizedTitle = normalizeKbText(title);
      const titleTokens = tokenize(normalizedTitle);
      const contentTokens = tokenize(normalizeKbText(`${kbModule} ${title} ${body}`));

      chunks.push({
        id: `${kbModule}#${i}`,
        module: kbModule,
        file,
        route,
        title,
        content: body,
        normalizedTitle,
        titleTokens,
        contentTokens,
      });
    }
  }

  const df = new Map<string, number>();
  let totalLen = 0;
  for (const chunk of chunks) {
    totalLen += chunk.contentTokens.length;
    const unique = new Set([...chunk.titleTokens, ...chunk.contentTokens]);
    for (const tok of unique) {
      df.set(tok, (df.get(tok) || 0) + 1);
    }
  }

  cachedChunks = chunks;
  cachedDocFreq = df;
  cachedAvgContentLen = chunks.length > 0 ? totalLen / chunks.length : 1;
  return cachedChunks;
};

const resolveFuzzyToken = (
  qt: string,
  dfMap: Map<string, number>,
): { token: string; weight: number } | null => {
  if ((dfMap.get(qt) || 0) > 0) return { token: qt, weight: 1.0 };
  if (qt.length < 4 || /^\d+$/.test(qt)) return null;

  let bestToken: string | null = null;
  let bestDf = 0;
  for (const [vocab, df] of dfMap.entries()) {
    if (Math.abs(vocab.length - qt.length) > 1) continue;
    if (vocab[0] !== qt[0] && vocab[vocab.length - 1] !== qt[qt.length - 1]) {
      continue;
    }
    if (isWithinEditDistanceOne(qt, vocab) && df > bestDf) {
      bestToken = vocab;
      bestDf = df;
    }
  }
  return bestToken ? { token: bestToken, weight: 0.78 } : null;
};

const scoreBm25 = (
  chunk: KbChunk,
  queryNormalized: string,
  queryTokens: string[],
  preferredModule: KbModule | undefined,
  totalDocs: number,
  dfMap: Map<string, number> = cachedDocFreq,
  avgContentLen: number = cachedAvgContentLen,
): number => {
  if (queryTokens.length === 0 || totalDocs === 0) return 0;

  const k1 = 1.5;
  const b = 0.75;
  const docLen = Math.max(1, chunk.contentTokens.length);

  const contentTf = new Map<string, number>();
  for (const tok of chunk.contentTokens) {
    contentTf.set(tok, (contentTf.get(tok) || 0) + 1);
  }
  const titleSet = new Set(chunk.titleTokens);

  let score = 0;
  for (const qt of queryTokens) {
    const resolved = resolveFuzzyToken(qt, dfMap);
    if (!resolved) continue;
    const df = dfMap.get(resolved.token) || 0;
    if (df === 0) continue;

    const idf = Math.log((totalDocs - df + 0.5) / (df + 0.5) + 1);
    const tf = contentTf.get(resolved.token) || 0;
    if (tf > 0) {
      const denom = tf + k1 * (1 - b + (b * docLen) / avgContentLen);
      score += resolved.weight * idf * ((tf * (k1 + 1)) / denom);
    }
    if (titleSet.has(resolved.token)) {
      score += resolved.weight * idf * 2.5;
    }
  }

  // Exact substring / bigram overlap boost in title
  const rawQueryWords = tokenize(queryNormalized);
  if (rawQueryWords.length >= 2) {
    for (let i = 0; i < rawQueryWords.length - 1; i++) {
      const bigram = `${rawQueryWords[i]} ${rawQueryWords[i + 1]}`;
      if (chunk.normalizedTitle.includes(bigram)) {
        score += 3.0;
      }
    }
  }

  if (preferredModule && chunk.module === preferredModule) {
    score *= 1.5;
  }

  return score;
};

export type HybridRetrievalMode =
  | "hybrid-openai"
  | "hybrid-gemini"
  | "hybrid-local"
  | "bm25-only";

const computeKbHash = (chunks: KbChunk[]): string => {
  const payload = chunks
    .map((c) => `${c.id}|${c.title}|${c.content}`)
    .join("\n");
  return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 16);
};

const loadCustomDocChunks = async (_userId?: string): Promise<KbChunk[]> => {
  if (mongoose.connection.readyState !== 1) return [];
  try {
    const docs = await AiKbDoc.find({ isGlobal: true }).sort({ updatedAt: -1 }).lean();
    const out: KbChunk[] = [];
    for (const doc of docs) {
      const kbModule: KbModule = VALID_MODULES[doc.module] ?? "system";
      const route = doc.route || "/guide";
      const raw = String(doc.content || "").trim();
      if (!raw) continue;

      const sections = raw.split(/\n##\s+/);
      if (sections.length > 1) {
        const preamble = sections[0].trim();
        if (preamble) {
          const normalizedTitle = normalizeKbText(doc.title);
          out.push({
            id: `custom:${String(doc._id)}#0`,
            module: kbModule,
            file: `custom:${doc.title}`,
            route,
            title: doc.title,
            content: preamble,
            normalizedTitle,
            titleTokens: tokenize(normalizedTitle),
            contentTokens: tokenize(
              normalizeKbText(`${kbModule} ${doc.title} ${preamble}`),
            ),
          });
        }
        for (let i = 1; i < sections.length; i++) {
          const sec = sections[i];
          const nlIdx = sec.indexOf("\n");
          const secTitle = (nlIdx === -1 ? sec : sec.slice(0, nlIdx)).trim();
          const body = (nlIdx === -1 ? "" : sec.slice(nlIdx + 1)).trim();
          if (!secTitle || !body) continue;
          const fullTitle = `${doc.title} — ${secTitle}`;
          const normalizedTitle = normalizeKbText(fullTitle);
          out.push({
            id: `custom:${String(doc._id)}#${i}`,
            module: kbModule,
            file: `custom:${doc.title}`,
            route,
            title: fullTitle,
            content: body,
            normalizedTitle,
            titleTokens: tokenize(normalizedTitle),
            contentTokens: tokenize(
              normalizeKbText(`${kbModule} ${fullTitle} ${body}`),
            ),
          });
        }
      } else {
        const normalizedTitle = normalizeKbText(doc.title);
        out.push({
          id: `custom:${String(doc._id)}#1`,
          module: kbModule,
          file: `custom:${doc.title}`,
          route,
          title: doc.title,
          content: raw,
          normalizedTitle,
          titleTokens: tokenize(normalizedTitle),
          contentTokens: tokenize(
            normalizeKbText(`${kbModule} ${doc.title} ${raw}`),
          ),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
};

export interface KbDocSummary {
  id: string;
  title: string;
  module: KbModule;
  route: string;
  source: "system" | "custom";
  file?: string;
  chunksCount: number;
  preview: string;
  updatedAt?: string;
}

export const kbRetriever = {
  searchKb: (
    query: string,
    options?: { module?: KbModule; topK?: number },
  ): KbSearchResult[] => {
    const chunks = loadKbIndex();
    if (chunks.length === 0) return [];

    const topK = options?.topK ?? 3;
    const { normalized, tokens } = expandQueryTokens(query);
    if (tokens.length === 0) return [];

    const rank = (pool: KbChunk[], preferred?: KbModule): KbSearchResult[] =>
      pool
        .map((chunk) => ({
          chunk,
          score: scoreBm25(chunk, normalized, tokens, preferred, chunks.length),
        }))
        .filter((r) => r.score > 0.2)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);

    if (options?.module) {
      const scoped = rank(
        chunks.filter((c) => c.module === options.module),
        options.module,
      );
      if (scoped.length > 0 && scoped[0].score >= 2.0) {
        return scoped;
      }
      // Fallback to all modules if scoped match is empty or weak
      return rank(chunks, options.module);
    }

    return rank(chunks);
  },

  searchKbHybrid: async (
    query: string,
    options?: { module?: KbModule; topK?: number; userId?: string },
  ): Promise<{ results: KbSearchResult[]; mode: HybridRetrievalMode }> => {
    const baseChunks = loadKbIndex();
    const customChunks = await loadCustomDocChunks(options?.userId);
    const chunks = [...baseChunks, ...customChunks];
    if (chunks.length === 0) {
      return { results: [], mode: "bm25-only" };
    }

    // Nếu có customChunks, tính lại docFreq động cho tập tổng hợp để không sót từ khóa mới
    const dynamicDf = new Map(cachedDocFreq);
    let totalLen = cachedAvgContentLen * Math.max(1, baseChunks.length);
    if (customChunks.length > 0) {
      for (const chunk of customChunks) {
        totalLen += chunk.contentTokens.length;
        const unique = new Set([...chunk.titleTokens, ...chunk.contentTokens]);
        for (const tok of unique) {
          dynamicDf.set(tok, (dynamicDf.get(tok) || 0) + 1);
        }
      }
    }
    const dynamicAvgLen = chunks.length > 0 ? totalLen / chunks.length : 1;

    const scoreChunkBm25 = (chunk: KbChunk, normalized: string, tokens: string[]) => {
      if (customChunks.length === 0) {
        return scoreBm25(chunk, normalized, tokens, undefined, chunks.length);
      }
      return scoreBm25(
        chunk,
        normalized,
        tokens,
        undefined,
        chunks.length,
        dynamicDf,
        dynamicAvgLen,
      );
    };

    const topK = options?.topK ?? 3;
    const { normalized, tokens } = expandQueryTokens(query);

    // 1. BM25 scores across all chunks (unbiased module score before RRF fusion)
    const bm25Scores = chunks.map((chunk) => ({
      chunk,
      score:
        tokens.length > 0 ? scoreChunkBm25(chunk, normalized, tokens) : 0,
    }));
    const bm25Ranked = [...bm25Scores]
      .filter((item) => item.score > 0.2)
      .sort((a, b) => b.score - a.score);

    const bm25RankMap = new Map<string, number>();
    bm25Ranked.forEach((item, idx) => {
      bm25RankMap.set(item.chunk.id, idx + 1);
    });
    const bm25ScoreMap = new Map<string, number>();
    bm25Scores.forEach((item) => {
      bm25ScoreMap.set(item.chunk.id, item.score);
    });

    // 2. Vector embeddings for KB chunks + query
    const kbHash = computeKbHash(chunks);
    const kbTexts = chunks.map(
      (c) => `[${c.module}] ${c.title}\n${c.content}`,
    );
    const kbEmb = await embeddingService.getOrComputeKbEmbeddings(
      kbHash,
      kbTexts,
    );

    const expandedQueryForLocal = Array.from(new Set([normalized, ...tokens]))
      .join(" ")
      .trim();
    const queryText =
      kbEmb.provider === "local" ? expandedQueryForLocal || query : query;
    const queryVec = await embeddingService.getOrComputeQueryEmbedding(
      queryText,
      kbEmb.provider,
    );

    const sampleVecLen = kbEmb.vectors[0]?.length ?? 0;
    if (
      !queryVec ||
      sampleVecLen === 0 ||
      queryVec.length !== sampleVecLen ||
      kbEmb.vectors.length !== chunks.length
    ) {
      return {
        results: kbRetriever.searchKb(query, options),
        mode: "bm25-only",
      };
    }

    const minCosine = kbEmb.provider === "local" ? 0.18 : 0.28;
    const vecRanked = chunks
      .map((chunk, idx) => ({
        chunk,
        cosine: cosineSimilarity(queryVec, kbEmb.vectors[idx]),
      }))
      .sort((a, b) => b.cosine - a.cosine);

    const vecRankMap = new Map<string, number>();
    const vecScoreMap = new Map<string, number>();
    vecRanked.forEach((item, idx) => {
      vecRankMap.set(item.chunk.id, idx + 1);
      vecScoreMap.set(item.chunk.id, item.cosine);
    });

    // 3. Reciprocal Rank Fusion (RRF)
    const RRF_K = 60;
    const W_BM25 = 0.55;
    const W_VEC = 0.45;

    const fused: KbSearchResult[] = [];
    for (const chunk of chunks) {
      const bm25Score = bm25ScoreMap.get(chunk.id) ?? 0;
      const cosine = vecScoreMap.get(chunk.id) ?? 0;
      const passesBm25 = bm25Score > 0.2;
      const passesVec = cosine >= minCosine;

      if (!passesBm25 && !passesVec) continue;

      let rrf = 0;
      if (passesBm25) {
        const rank = bm25RankMap.get(chunk.id)!;
        rrf += W_BM25 / (RRF_K + rank);
      }
      if (passesVec) {
        const rank = vecRankMap.get(chunk.id)!;
        rrf += W_VEC / (RRF_K + rank);
      }

      if (options?.module && chunk.module === options.module) {
        rrf *= 1.25;
      }

      fused.push({ chunk, score: rrf });
    }

    fused.sort((a, b) => b.score - a.score);

    return {
      results: fused.slice(0, topK),
      mode: `hybrid-${kbEmb.provider}` as HybridRetrievalMode,
    };
  },

  clearCache: (): void => {
    cachedChunks = null;
    cachedDocFreq = new Map();
    cachedAvgContentLen = 1;
    embeddingService.clearCache();
  },

  listAllDocs: async (userId?: string): Promise<{
    docs: KbDocSummary[];
    totalChunks: number;
  }> => {
    const baseChunks = loadKbIndex();
    const byFile = new Map<string, KbChunk[]>();
    for (const c of baseChunks) {
      const list = byFile.get(c.file) || [];
      list.push(c);
      byFile.set(c.file, list);
    }

    const systemDocs: KbDocSummary[] = [];
    for (const [file, list] of byFile.entries()) {
      const first = list[0];
      systemDocs.push({
        id: `system:${file}`,
        title: list.map((x) => x.title).slice(0, 2).join(" · "),
        module: first.module,
        route: first.route,
        source: "system",
        file,
        chunksCount: list.length,
        preview: list
          .map((x) => `• ${x.title}`)
          .join("\n")
          .slice(0, 320),
      });
    }

    const customDocs: KbDocSummary[] = [];
    let customChunksTotal = 0;
    if (mongoose.connection.readyState === 1) {
      const rows = await AiKbDoc.find({ isGlobal: true }).sort({ updatedAt: -1 }).lean();
      for (const row of rows) {
        const secCount = Math.max(
          1,
          String(row.content || "").split(/\n##\s+/).length - 1 || 1,
        );
        customChunksTotal += secCount;
        customDocs.push({
          id: String(row._id),
          title: row.title,
          module: (VALID_MODULES[row.module] ?? "system") as KbModule,
          route: row.route || "/guide",
          source: "custom",
          chunksCount: secCount,
          preview: String(row.content || "").slice(0, 280),
          updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : undefined,
        });
      }
    }

    return {
      docs: [...customDocs, ...systemDocs],
      totalChunks: baseChunks.length + customChunksTotal,
    };
  },

  createCustomDoc: async (
    userId: string,
    input: {
      title: string;
      module?: KbModule;
      route?: string;
      content: string;
    },
  ) => {
    if (!Types.ObjectId.isValid(userId)) {
      throw new Error("USER_ID_INVALID");
    }
    const title = String(input.title || "").trim();
    const content = String(input.content || "").trim();
    if (!title || !content) {
      throw new Error("DOC_TITLE_AND_CONTENT_REQUIRED");
    }
    const kbModule: KbModule =
      (input.module && VALID_MODULES[input.module]) || "system";
    const route = String(input.route || "/guide").trim() || "/guide";

    const doc = await AiKbDoc.create({
      userId: new Types.ObjectId(userId),
      title,
      module: kbModule,
      route,
      content,
      isGlobal: true,
    });
    kbRetriever.clearCache();
    return {
      id: String(doc._id),
      title: doc.title,
      module: doc.module,
      route: doc.route,
      source: "custom" as const,
      chunksCount: Math.max(1, content.split(/\n##\s+/).length - 1 || 1),
      preview: content.slice(0, 280),
      updatedAt: doc.updatedAt.toISOString(),
    };
  },

  deleteCustomDoc: async (_userId: string, docId: string): Promise<boolean> => {
    if (!Types.ObjectId.isValid(docId)) {
      throw new Error("INVALID_ID");
    }
    const res = await AiKbDoc.findByIdAndDelete(new Types.ObjectId(docId));
    if (res) kbRetriever.clearCache();
    return Boolean(res);
  },
};
