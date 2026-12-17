/**
 * Grounded Assistant Conversation & Orchestration Service
 *
 * Implements isolated AI assistant conversations, strict ownership control,
 * 30-day retention with scheduled purge, grounded answer orchestration,
 * quota lease lifecycle, and data/usage redaction.
 */

import {
  resolveAssistantCommerce,
  commerceCitations,
  readCommerceContext,
  hydrateAssistantCommerce,
} from "./commerce.service";
import type { CommerceDb } from "./commerce-search.service";
import { prisma as globalPrisma } from "@server/database/prisma";
import type { AiProvider } from "@server/infrastructure/ai/provider";
import {
  reserveAiBudget,
  settleAiBudget,
  releaseAiBudget,
} from "@server/infrastructure/ai/quota";
import {
  buildEvidenceBundle,
  isGreetingQuery,
  isCatalogOverviewQuery,
} from "./evidence.service";
import {
  validateAssistantAnswer,
  buildDeterministicAnswer,
} from "./grounding.service";
import type {
  Principal,
  ConversationDto,
  AssistantMessageDto,
  CreateConversationInput,
  AppendMessageInput,
  AnswerInput,
  AssistantAnswerDto,
  EvidenceCitation,
} from "@shared/types/assistant";
import type { AssistantCommerce } from "@shared/types/assistant-commerce";

export interface AssistantDb {
  assistantConversation: {
    create(args: { data: any }): Promise<any>;
    findUnique(args: { where: { id: string } }): Promise<any | null>;
    findMany(args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, unknown>;
    }): Promise<any[]>;
    update(args: {
      where: { id: string };
      data: Record<string, unknown>;
    }): Promise<any>;
    delete(args: { where: { id: string } }): Promise<any>;
    deleteMany(args: {
      where: Record<string, unknown>;
    }): Promise<{ count: number }>;
  };
  assistantMessage: {
    create(args: { data: any }): Promise<any>;
    findMany(args: {
      where: { conversationId: string };
      orderBy?: Record<string, unknown>;
      take?: number;
    }): Promise<any[]>;
  };
  product?: any;
  dataSource?: any;
  benchmarkMeasurement?: any;
  productScoreSnapshot?: any;
}

const RETENTION_DAYS = 30;

function checkConversationOwnership(conv: any, principal: Principal): void {
  if (principal.role === "ADMIN") {
    return; // Admin bypass for auditing/investigation
  }

  if (conv.userId && principal.userId) {
    if (conv.userId !== principal.userId) {
      throw new Error("FORBIDDEN: User does not own this conversation");
    }
    return;
  }

  if (conv.anonymousTokenHash && principal.anonymousTokenHash) {
    if (conv.anonymousTokenHash !== principal.anonymousTokenHash) {
      throw new Error("FORBIDDEN: Anonymous token mismatch for conversation");
    }
    return;
  }

  throw new Error("FORBIDDEN: Unauthorized conversation access");
}

/**
 * Khởi tạo cuộc hội thoại trợ lý mua sắm mới với thời hạn lưu trữ 30 ngày (`RETENTION_DAYS`).
 */
export async function createConversation(
  principal: Principal,
  input: CreateConversationInput = {},
  db: AssistantDb = globalPrisma as unknown as AssistantDb,
): Promise<ConversationDto> {
  const expiresAt = new Date(Date.now() + RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const title = input.title?.trim() || "Tư vấn sản phẩm";

  const conv = await db.assistantConversation.create({
    data: {
      userId: principal.userId || null,
      anonymousTokenHash: principal.anonymousTokenHash || null,
      title,
      status: "ACTIVE",
      expiresAt,
    },
  });

  return {
    id: conv.id,
    userId: conv.userId,
    anonymousTokenHash: conv.anonymousTokenHash,
    title: conv.title,
    createdAt: conv.createdAt.toISOString
      ? conv.createdAt.toISOString()
      : String(conv.createdAt),
    updatedAt: conv.updatedAt.toISOString
      ? conv.updatedAt.toISOString()
      : String(conv.updatedAt),
    expiresAt: conv.expiresAt.toISOString
      ? conv.expiresAt.toISOString()
      : String(conv.expiresAt),
    messagesCount: 0,
  };
}

/**
 * Liệt kê các cuộc hội thoại `ACTIVE` của người dùng đăng nhập hoặc khách ẩn danh (`anonymousTokenHash`).
 */
export async function listUserConversations(
  principal: Principal,
  db: AssistantDb = globalPrisma as unknown as AssistantDb,
): Promise<ConversationDto[]> {
  const where: Record<string, unknown> = {
    status: "ACTIVE",
  };

  if (principal.userId) {
    where.userId = principal.userId;
  } else if (principal.anonymousTokenHash) {
    where.anonymousTokenHash = principal.anonymousTokenHash;
  } else {
    return [];
  }

  const list = await db.assistantConversation.findMany({
    where,
    orderBy: { updatedAt: "desc" },
  });

  return list.map((c) => ({
    id: c.id,
    userId: c.userId,
    anonymousTokenHash: c.anonymousTokenHash,
    title: c.title,
    createdAt: c.createdAt.toISOString
      ? c.createdAt.toISOString()
      : String(c.createdAt),
    updatedAt: c.updatedAt.toISOString
      ? c.updatedAt.toISOString()
      : String(c.updatedAt),
    expiresAt: c.expiresAt.toISOString
      ? c.expiresAt.toISOString()
      : String(c.expiresAt),
    messagesCount: c.messages?.length || 0,
  }));
}

/**
 * Lấy tối đa 50 tin nhắn gần nhất của cuộc hội thoại (theo thứ tự thời gian tăng dần)
 * và hydrate lại dữ liệu thẻ sản phẩm/so sánh mới nhất từ catalog.
 */
export async function getConversationMessages(
  conversationId: string,
  principal: Principal,
  db: AssistantDb = globalPrisma as unknown as AssistantDb,
): Promise<AssistantMessageDto[]> {
  const conv = await db.assistantConversation.findUnique({
    where: { id: conversationId },
  });

  if (!conv) {
    throw new Error("NOT_FOUND: Conversation not found");
  }

  checkConversationOwnership(conv, principal);

  const rawMessages = await db.assistantMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  rawMessages.sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );

  return Promise.all(
    rawMessages.map(async (m) => ({
      id: m.id,
      conversationId: m.conversationId,
      role: m.role as "USER" | "ASSISTANT",
      content: m.content,
      commerce: await hydrateAssistantCommerce(
        m.citations,
        db as unknown as CommerceDb,
      ),
      followUpQuestion: m.followUpQuestion,
      citations: Array.isArray(m.citations) ? m.citations : [],
      claims: Array.isArray(m.claims) ? m.claims : [],
      usage: m.usage || null,
      isGrounded: Boolean(m.isGrounded),
      fallbackReason: m.fallbackReason,
      createdAt: m.createdAt.toISOString
        ? m.createdAt.toISOString()
        : String(m.createdAt),
    })),
  );
}

/**
 * Lưu tin nhắn của người dùng vào cuộc hội thoại sau khi kiểm tra quyền sở hữu.
 */
export async function appendUserMessage(
  input: AppendMessageInput,
  principal: Principal,
  db: AssistantDb = globalPrisma as unknown as AssistantDb,
): Promise<AssistantMessageDto> {
  const conv = await db.assistantConversation.findUnique({
    where: { id: input.conversationId },
  });

  if (!conv) {
    throw new Error("NOT_FOUND: Conversation not found");
  }

  checkConversationOwnership(conv, principal);

  const msg = await db.assistantMessage.create({
    data: {
      conversationId: input.conversationId,
      role: input.role || "USER",
      content: input.content.trim(),
      isGrounded: true,
    },
  });

  await db.assistantConversation.update({
    where: { id: input.conversationId },
    data: { updatedAt: new Date() },
  });

  return {
    id: msg.id,
    conversationId: msg.conversationId,
    role: msg.role as "USER" | "ASSISTANT",
    content: msg.content,
    citations: [],
    claims: [],
    usage: null,
    isGrounded: true,
    createdAt: msg.createdAt.toISOString
      ? msg.createdAt.toISOString()
      : String(msg.createdAt),
  };
}

/**
 * Điều phối trả lời câu hỏi trợ lý AI theo luồng:
 * kiểm tra sở hữu → đặt chỗ quota (`reserveAiBudget`) → tiền phân giải ngữ cảnh
 * thương mại (`resolveAssistantCommerce`) để lấy thẻ sản phẩm/bảng so sánh →
 * thu thập bằng chứng RAG (`buildEvidenceBundle`), luôn gọi AI provider với lịch sử hội thoại,
 * kiểm chứng grounding (`validateAssistantAnswer`) và fallback tất định nếu provider lỗi hoặc thiếu bằng chứng.
 */
export async function answerQuestion(
  input: AnswerInput,
  principal: Principal,
  provider: AiProvider,
  signal: AbortSignal,
  db: AssistantDb = globalPrisma as unknown as AssistantDb,
): Promise<AssistantAnswerDto> {
  const conv = await db.assistantConversation.findUnique({
    where: { id: input.conversationId },
  });

  if (!conv) {
    throw new Error("NOT_FOUND: Conversation not found");
  }

  checkConversationOwnership(conv, principal);

  // 1. Append user question to history
  await db.assistantMessage.create({
    data: {
      conversationId: input.conversationId,
      role: "USER",
      content: input.content.trim(),
      isGrounded: true,
    },
  });

  // 2. Reserve budget quota fail-closed
  const lease = await reserveAiBudget({
    userId: principal.userId || undefined,
    anonymousTokenHash: principal.anonymousTokenHash || undefined,
    ip: principal.ip,
  });

  if (!lease.granted) {
    const rateLimitFallback: AssistantAnswerDto = {
      conversationId: conv.id,
      answer:
        "Hệ thống đang tiếp nhận lượng truy vấn lớn hoặc bạn đã chạm giới hạn yêu cầu tạm thời. Vui lòng thử lại sau ít phút.",
      followUpQuestion: "Bạn có muốn xem lại các sản phẩm vừa tham khảo không?",
      citations: [],
      claims: [],
      isGrounded: true,
      fallbackReason: lease.reason || "QUOTA_EXCEEDED",
    };

    await db.assistantMessage.create({
      data: {
        conversationId: input.conversationId,
        role: "ASSISTANT",
        content: rateLimitFallback.answer,
        followUpQuestion: rateLimitFallback.followUpQuestion,
        citations: [],
        claims: [],
        usage: null,
        isGrounded: true,
        fallbackReason: rateLimitFallback.fallbackReason,
      },
    });

    return rateLimitFallback;
  }

  // References are read only after ownership and quota checks. Each response writes
  // its own immutable result context, avoiding conversation metadata lost updates.
  let recent: Array<{
    role: string;
    content: string;
    citations?: unknown;
    createdAt: Date | string;
  }> = [];
  let commerceResult:
    | { commerce: AssistantCommerce; answer: string }
    | undefined;
  let bundle: Awaited<ReturnType<typeof buildEvidenceBundle>>;
  try {
    recent = await db.assistantMessage.findMany({
      where: { conversationId: conv.id },
      orderBy: { createdAt: "desc" },
      take: 12,
    });
    const context = recent
      .map((m) => readCommerceContext(m.citations))
      .find(Boolean);

    commerceResult =
      isCatalogOverviewQuery(input.content) || isGreetingQuery(input.content)
        ? undefined
        : await resolveAssistantCommerce(
            input,
            context,
            db as unknown as CommerceDb,
          );

    const commerceProducts = commerceResult?.commerce.products ?? [];
    const matchedProductIds = input.productIds?.length
      ? input.productIds
      : commerceProducts.length > 0
        ? [...new Set(commerceProducts.map((p) => p.productId))]
        : undefined;
    const matchedVariantIds = input.variantIds?.length
      ? input.variantIds
      : commerceProducts.some((p) => p.variantId)
        ? commerceProducts
            .map((p) => p.variantId)
            .filter((id): id is string => Boolean(id))
        : undefined;
    const matchedProductRefs =
      !input.productIds?.length && !input.variantIds?.length && commerceProducts.length > 0
        ? commerceProducts.map((p) => ({
            productId: p.productId,
            ...(p.variantId ? { variantId: p.variantId } : {}),
          }))
        : undefined;

    // 3. Build evidence bundle
    bundle = await buildEvidenceBundle(
      {
        query: input.content,
        productIds: matchedProductIds,
        variantIds: matchedVariantIds,
        productRefs: matchedProductRefs,
        market: input.market,
      },
      db as any,
    );
  } catch (error) {
    await releaseAiBudget(lease);
    throw error;
  }

  const mergeCitations = (
    validated: EvidenceCitation[],
  ): EvidenceCitation[] => {
    if (!commerceResult) return validated;
    const commerceCits = commerceCitations(commerceResult.commerce);
    const coveredProducts = new Set(
      commerceResult.commerce.products.map((p) => `src_product_${p.productId}`),
    );
    const seen = new Set(commerceCits.map((c) => c.id));
    const extras = validated.filter(
      (c) => !seen.has(c.id) && !coveredProducts.has(c.id),
    );
    return [...commerceCits, ...extras];
  };

  const applyCommerceFallback = (reason: string): AssistantAnswerDto => {
    if (
      commerceResult &&
      (commerceResult.commerce.products.length > 0 ||
        commerceResult.commerce.kind === "comparison" ||
        commerceResult.commerce.kind === "clarification")
    ) {
      return {
        conversationId: conv.id,
        answer: commerceResult.answer,
        commerce: commerceResult.commerce,
        citations: commerceCitations(commerceResult.commerce),
        claims: [],
        isGrounded: true,
        fallbackReason: reason,
        followUpQuestion:
          commerceResult.commerce.kind === "search" &&
          commerceResult.commerce.products.length >= 2
            ? "So sánh hai sản phẩm đầu tiên"
            : undefined,
      };
    }

    const fallback = buildDeterministicAnswer(bundle, reason);
    return {
      ...fallback,
      conversationId: conv.id,
      ...(commerceResult
        ? {
            commerce: commerceResult.commerce,
            citations: mergeCitations(fallback.citations),
          }
        : {}),
    };
  };

  let finalAnswerDto: AssistantAnswerDto;
  let usageToSettle = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    latencyMs: 0,
  };

  try {
    // 4. Build friendly RAG & commerce context
    let productContextText = "";
    if (bundle.products.length > 0) {
      productContextText =
        "\n\n[Dữ liệu sản phẩm thực tế từ hệ thống Shop]:\n" +
        bundle.products
          .map((p, idx) => {
            const priceFormatted =
              Number(p.livePriceVnd).toLocaleString("vi-VN") + "đ";
            const stock =
              p.liveStock > 0
                ? `Còn ${p.liveStock} sản phẩm (liveStock=${p.liveStock})`
                : "Tạm hết hàng (liveStock=0)";
            const specsList = Object.entries(p.specs || {})
              .map(
                ([k, v]) => `${k}: ${v?.value}${v?.unit ? " " + v.unit : ""}`,
              )
              .join(", ");

            let reviewText = "Chưa có đánh giá nào từ khách hàng.";
            if (p.reviews && p.reviews.length > 0) {
              const ratings = p.reviews.map((r) => r.rating);
              const avg = (
                ratings.reduce((a, b) => a + b, 0) / ratings.length
              ).toFixed(1);
              const sampleComments = p.reviews
                .map((r) => (r.comment ? `"${r.comment}"` : null))
                .filter(Boolean)
                .slice(0, 3)
                .join("; ");
              reviewText = `Đánh giá trung bình ${avg}/5★ (${p.reviews.length} đánh giá).${sampleComments ? ` Nhận xét tiêu biểu: ${sampleComments}` : ""}`;
            }

            return (
              `${idx + 1}. ${p.productName} (productId: ${p.productId}, citationId: src_product_${p.productId}, Hãng: ${p.brand})\n` +
              `   - Giá niêm yết: ${priceFormatted} (livePriceVnd=${p.livePriceVnd})\n` +
              `   - Kho hàng: ${stock}\n` +
              (specsList ? `   - Thông số kỹ thuật: ${specsList}\n` : "") +
              `   - Feedback/Đánh giá người mua: ${reviewText}`
            );
          })
          .join("\n\n");
    } else if (bundle.catalogOverview) {
      const overview = bundle.catalogOverview;
      const categoryLines = overview.categories.map(
        (c) =>
          `- ${c.name} (${c.count} sản phẩm): ${c.examples.map((e) => e.name).join(", ")}`,
      );
      productContextText =
        `\n\n[Tổng quan danh mục đang bán tại Shop QR — Tổng ${overview.totalProducts} sản phẩm]:\n` +
        (categoryLines.length > 0
          ? categoryLines.join("\n")
          : "Hiện shop chưa có sản phẩm nào đang bán.");
    } else if (!isGreetingQuery(input.content)) {
      productContextText =
        "\n\n[Trạng thái tra cứu kho Shop QR]: Không tìm thấy sản phẩm khớp trực tiếp với truy vấn này trong danh mục đang bán. Nếu khách hỏi tìm/giá một sản phẩm cụ thể không có trong dữ liệu, hãy nói rõ shop hiện chưa có sản phẩm phù hợp và gợi ý đổi từ khóa hoặc khoảng giá; tuyệt đối không tự bịa tên sản phẩm, giá bán, tồn kho hay thông số.";
    }

    let comparisonContextText = "";
    if (commerceResult?.commerce.comparison) {
      const comp = commerceResult.commerce.comparison;
      comparisonContextText =
        "\n\n[Bảng so sánh cấu hình từ hệ thống]:\n" +
        comp.rows
          .map((r) => `- ${r.label}: ${r.values[0]} | ${r.values[1]}`)
          .join("\n") +
        `\nTóm tắt hệ thống: ${comp.summary.join(" ")}`;
    }

    const ragSystemInstructions =
      "Bạn là Clawd Chef, trợ lý mua sắm của Shop QR. Cửa hàng bán nhiều nhóm hàng; chỉ nêu sản phẩm có trong dữ liệu được cung cấp.\n" +
      "Trả lời đúng câu hỏi của khách bằng tiếng Việt tự nhiên, ngắn gọn và hữu ích. Không tự suy đoán hãng, giá, tồn kho, thông số, đánh giá hay ưu điểm ngoài dữ liệu. Nếu thiếu bằng chứng hoặc không có sản phẩm khớp, nói rõ chưa có thông tin.\n" +
      "Khi có sản phẩm trong dữ liệu xác minh (`products` khác rỗng), mỗi thông tin giá/tồn kho/thông số được nêu PHẢI có phần tử trong `claims` với đúng các khóa: `type` (PRICE|STOCK|NUMERIC_SPEC|SCORE|BENCHMARK), `subjectProduct` (productId), `field` (`livePriceVnd`|`liveStock`|tên thông số), `claimedValue`, `claimText`, và `citations` chứa ID nguồn hợp lệ (ví dụ `src_product_<productId>`).\n" +
      'Trả về JSON hợp lệ gồm: {"answer": string (Markdown), "followUpQuestion": string (một câu gợi ý ngắn), "citations": string[], "claims": [...]}. Khi chỉ chào hỏi, tổng quan danh mục, hoặc không có sản phẩm trong `products`, để `citations` và `claims` là [].';

    const compactBundle = {
      bundleId: bundle.bundleId,
      query: bundle.query,
      ...(bundle.catalogOverview
        ? { catalogOverview: bundle.catalogOverview }
        : {}),
      products: bundle.products,
      citations: bundle.citations,
      activeSourceIds: bundle.activeSourceIds,
      revokedSourceIds: bundle.revokedSourceIds,
    };

    const userPromptContent = `Câu hỏi của khách hàng: ${input.content}${productContextText}${comparisonContextText}\n\n[Dữ liệu xác minh]:\n${JSON.stringify(compactBundle)}`;

    const orderedRecent = [...recent].sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
    const priorMessages = orderedRecent
      .slice(0, Math.max(0, orderedRecent.length - 1))
      .slice(-6)
      .filter((m) => typeof m.content === "string" && m.content.trim().length > 0)
      .map((m) => ({
        role: (m.role === "ASSISTANT" ? "assistant" : "user") as
          | "assistant"
          | "user",
        content: m.content.trim(),
      }));

    // Call provider-neutral AI
    const aiResult = await provider.generate(
      {
        systemPrompt: ragSystemInstructions,
        messages: [
          ...priorMessages,
          {
            role: "user",
            content: userPromptContent,
          },
        ],
        responseFormat: "json",
      },
      { signal },
    );

    usageToSettle = {
      promptTokens: aiResult.usage.promptTokens,
      completionTokens: aiResult.usage.completionTokens,
      totalTokens: aiResult.usage.totalTokens,
      latencyMs: aiResult.usage.latencyMs,
    };

    if (
      aiResult.finishReason === "stop" &&
      (aiResult.parsedJson || aiResult.text)
    ) {
      let candidateAnswer = "";
      let candidateFollowUp: string | undefined = undefined;

      if (aiResult.parsedJson && typeof aiResult.parsedJson === "object") {
        const parsed = aiResult.parsedJson as Record<string, unknown>;
        if (
          typeof parsed.answer === "string" &&
          parsed.answer.trim().length > 0
        ) {
          candidateAnswer = parsed.answer.trim();
          if (
            typeof parsed.followUpQuestion === "string" &&
            parsed.followUpQuestion.trim().length > 0
          ) {
            candidateFollowUp = parsed.followUpQuestion.trim();
          }
        }
      }

      if (
        !candidateAnswer &&
        aiResult.text &&
        aiResult.text.trim().length > 0
      ) {
        candidateAnswer = aiResult.text.trim();
      }

      // Grounding check for verification tests
      const grounding = aiResult.parsedJson
        ? validateAssistantAnswer(aiResult.parsedJson, bundle)
        : null;

      const userQueryDigits = new Set(
        (input.content.match(/\d+/g) || []).map((d) => d.replace(/^0+/, "")),
      );
      const ungroundedPriceInNoMatch =
        bundle.products.length === 0 &&
        !bundle.catalogOverview &&
        !isGreetingQuery(input.content) &&
        (
          candidateAnswer.match(
            /(?:\b\d{1,3}(?:[.,]\d{3})+\s*(?:₫|đ|vnd)|\b\d+(?:[.,]\d+)?\s*(?:triệu|tr|nghìn|ngàn|k)(?:\s*(?:₫|đ|vnd))?)(?![a-z0-9])/gi,
          ) || []
        ).some((priceMatch) => {
          const digits = priceMatch.replace(/\D/g, "").replace(/^0+/, "");
          return Boolean(digits) && !userQueryDigits.has(digits);
        });

      const requiresProductClaims = bundle.products.length > 0;
      const hasRequiredGrounding =
        !requiresProductClaims ||
        (grounding !== null &&
          grounding.groundedClaims.length > 0 &&
          grounding.validatedCitations.length > 0);

      if (
        grounding &&
        grounding.valid &&
        !grounding.fallbackNeeded &&
        !ungroundedPriceInNoMatch &&
        hasRequiredGrounding
      ) {
        const defaultFollowUp =
          commerceResult?.commerce.kind === "search" &&
          commerceResult.commerce.products.length >= 2
            ? "So sánh hai sản phẩm đầu tiên"
            : "Bạn ưu tiên mức giá tiết kiệm hay hiệu năng xử lý cao hơn cho nhu cầu của mình?";

        const catalogOverviewCitations =
          bundle.catalogOverview && grounding.validatedCitations.length === 0
            ? bundle.catalogOverview.categories
                .flatMap((category) =>
                  category.examples.map(
                    (example) => bundle.citations[`src_product_${example.id}`],
                  ),
                )
                .filter((citation): citation is EvidenceCitation =>
                  Boolean(citation),
                )
            : grounding.validatedCitations;

        finalAnswerDto = {
          conversationId: conv.id,
          answer: grounding.sanitizedAnswer || candidateAnswer,
          ...(commerceResult ? { commerce: commerceResult.commerce } : {}),
          followUpQuestion:
            candidateFollowUp ||
            (typeof (aiResult.parsedJson as Record<string, unknown> | null)
              ?.followUpQuestion === "string"
              ? ((aiResult.parsedJson as Record<string, unknown>)
                  .followUpQuestion as string)
              : undefined) ||
            defaultFollowUp,
          citations: mergeCitations(catalogOverviewCitations),
          claims: grounding.groundedClaims,
          isGrounded: true,
        };
      } else {
        const reason = ungroundedPriceInNoMatch
          ? "NO_MATCH"
          : grounding?.fallbackReason || "GROUNDING_FAILED";
        finalAnswerDto = applyCommerceFallback(reason);
      }
    } else {
      finalAnswerDto = applyCommerceFallback(
        aiResult.finishReason === "refusal"
          ? "PROVIDER_REFUSAL"
          : "PROVIDER_ERROR",
      );
    }
  } catch (err) {
    console.warn(
      "[Assistant Orchestration] Generation error, applying fallback:",
      err,
    );
    finalAnswerDto = applyCommerceFallback("EXECUTION_EXCEPTION");
  }

  // 6. Settle AI budget
  await settleAiBudget(lease, usageToSettle);

  // 7. Persist redacted assistant message
  const assistantMsg = await db.assistantMessage.create({
    data: {
      conversationId: input.conversationId,
      role: "ASSISTANT",
      content: finalAnswerDto.answer,
      followUpQuestion: finalAnswerDto.followUpQuestion,
      citations: finalAnswerDto.citations,
      claims: finalAnswerDto.claims,
      usage: {
        model: provider.providerName,
        promptTokens: usageToSettle.promptTokens,
        completionTokens: usageToSettle.completionTokens,
        totalTokens: usageToSettle.totalTokens,
        latencyMs: usageToSettle.latencyMs,
      },
      isGrounded: finalAnswerDto.isGrounded,
      fallbackReason: finalAnswerDto.fallbackReason,
    },
  });

  await db.assistantConversation.update({
    where: { id: input.conversationId },
    data: { updatedAt: new Date() },
  });

  return {
    ...finalAnswerDto,
    messageId: assistantMsg.id,
  };
}

/**
 * Xóa cuộc hội thoại sau khi xác minh quyền sở hữu (idempotent nếu không còn tồn tại).
 */
export async function deleteConversation(
  conversationId: string,
  principal: Principal,
  db: AssistantDb = globalPrisma as unknown as AssistantDb,
): Promise<boolean> {
  const conv = await db.assistantConversation.findUnique({
    where: { id: conversationId },
  });

  if (!conv) {
    return true; // Idempotent
  }

  checkConversationOwnership(conv, principal);

  await db.assistantConversation.delete({
    where: { id: conversationId },
  });

  return true;
}

/**
 * Dọn dẹp các cuộc hội thoại trợ lý đã quá hạn lưu trữ (`expiresAt <= now`).
 *
 * @returns Số lượng cuộc hội thoại đã xóa
 */
export async function purgeExpiredConversations(
  now: Date = new Date(),
  db: AssistantDb = globalPrisma as unknown as AssistantDb,
): Promise<number> {
  const result = await db.assistantConversation.deleteMany({
    where: {
      expiresAt: { lte: now },
    },
  });

  return result.count;
}
