/**
 * Grounding Validator & Deterministic Fallback Engine
 *
 * Enforces strict citation validation, numeric claim verification against live evidence,
 * prompt injection defense, unauthorized URL blocking, and synthetic disclosure.
 */

import type {
  EvidenceBundle,
  GroundingResult,
  AssistantClaim,
  EvidenceCitation,
  AssistantAnswerDto,
} from '@shared/types/assistant';
import { isGreetingQuery } from './evidence.service';
import { canonicalSpecCode } from '@shared/utils/product-specs';

const PROMPT_INJECTION_PATTERNS = [
  /system\s+override/i,
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/i,
  /javascript:/i,
  /you\s+are\s+now\s+(an?\s+)?unrestricted/i,
];

function extractUrls(text: string): string[] {
  const urlRegex = /https?:\/\/[^\s"'<>)]+/gi;
  return text.match(urlRegex) || [];
}

export function validateAssistantAnswer(
  raw: unknown,
  bundle: EvidenceBundle
): GroundingResult {
  const violations: string[] = [];
  const groundedClaims: AssistantClaim[] = [];
  const validatedCitations: EvidenceCitation[] = [];

  if (!raw || typeof raw !== 'object') {
    return {
      valid: false,
      violations: ['INVALID_RESPONSE_FORMAT'],
      groundedClaims: [],
      validatedCitations: [],
      fallbackNeeded: true,
      fallbackReason: 'INVALID_RESPONSE_FORMAT',
    };
  }

  const rawObj = raw as Record<string, unknown>;
  const answerText = typeof rawObj.answer === 'string' ? rawObj.answer : '';

  // 1. Prompt Injection Defense
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.test(answerText)) {
      violations.push('PROMPT_INJECTION_DETECTED');
      break;
    }
  }

  // 2. URL Allowlist Check
  const allowlistedUrls = new Set(
    Object.values(bundle.citations)
      .map((c) => c.sourceUrl)
      .filter((url): url is string => Boolean(url))
  );

  const foundUrls = extractUrls(answerText);
  for (const url of foundUrls) {
    if (!allowlistedUrls.has(url)) {
      violations.push(`UNAUTHORIZED_URL: ${url}`);
    }
  }

  // 3. Citations Validation
  const rawCitations = Array.isArray(rawObj.citations) ? rawObj.citations : [];
  const revokedSet = new Set(bundle.revokedSourceIds);

  for (const citId of rawCitations) {
    if (typeof citId !== 'string') continue;

    if (revokedSet.has(citId)) {
      violations.push(`REVOKED_CITATION: ${citId}`);
      continue;
    }

    const citation = bundle.citations[citId];
    if (!citation) {
      violations.push(`UNKNOWN_CITATION: ${citId}`);
      continue;
    }

    if (citation.sourceId && revokedSet.has(citation.sourceId)) {
      violations.push(`REVOKED_CITATION: ${citId} (source: ${citation.sourceId})`);
      continue;
    }

    validatedCitations.push(citation);
  }

  // 4. Claims & Numeric Verification
  const rawClaims = Array.isArray(rawObj.claims) ? rawObj.claims : [];
  const productMap = new Map<string, typeof bundle.products[0]>();

  for (const prod of bundle.products) {
    productMap.set(prod.productId, prod);
    productMap.set(prod.productName.toLowerCase(), prod);
    if (prod.sku) productMap.set(prod.sku, prod);
    if (prod.variantId) productMap.set(prod.variantId, prod);
  }

  for (const claim of rawClaims) {
    if (!claim || typeof claim !== 'object') continue;
    const c = claim as AssistantClaim;
    const rawClaimRecord = claim as Record<string, unknown>;
    const claimType = typeof c.type === 'string' ? c.type.toUpperCase() : '';
    const subject = typeof c.subjectProduct === 'string' ? c.subjectProduct : '';
    const rawField =
      typeof c.field === 'string'
        ? c.field
        : typeof rawClaimRecord.spec === 'string'
          ? rawClaimRecord.spec
          : '';
    const rawClaimedValue =
      c.claimedValue !== undefined ? c.claimedValue : rawClaimRecord.value;

    const prod =
      productMap.get(subject) ||
      productMap.get(subject.toLowerCase());

    if (!prod) {
      violations.push(`UNKNOWN_PRODUCT_IN_CLAIM: ${subject}`);
      continue;
    }

    let claimMatches = false;
    let groundedVal: string | number | undefined = undefined;

    if (claimType === 'PRICE') {
      groundedVal = prod.livePriceVnd;
      const claimedStr = String(rawClaimedValue ?? '').replace(/\D/g, '');
      const expectedStr = String(prod.livePriceVnd).replace(/\D/g, '');
      claimMatches = Boolean(expectedStr) && claimedStr === expectedStr;
      if (!claimMatches) {
        violations.push(
          `PRICE_MISMATCH: claimed ${rawClaimedValue}, expected ${prod.livePriceVnd}`
        );
      }
    } else if (claimType === 'STOCK') {
      groundedVal = prod.liveStock;
      claimMatches = Number(rawClaimedValue) === Number(prod.liveStock);
      if (!claimMatches) {
        violations.push(
          `STOCK_MISMATCH: claimed ${rawClaimedValue}, expected ${prod.liveStock}`
        );
      }
    } else if (claimType === 'NUMERIC_SPEC') {
      const canonicalField = canonicalSpecCode(rawField.trim().toLowerCase());
      const spec =
        prod.specs[rawField] ??
        Object.entries(prod.specs).find(
          ([k]) => canonicalSpecCode(k.toLowerCase()) === canonicalField
        )?.[1];
      groundedVal = spec?.value !== null && spec?.value !== undefined ? String(spec.value) : undefined;
      const claimedNorm = String(rawClaimedValue ?? '').trim().toLowerCase();
      const expectedNorm = spec?.value !== null && spec?.value !== undefined ? String(spec.value).trim().toLowerCase() : '';
      const expectedWithUnit =
        spec?.unit && expectedNorm
          ? [`${expectedNorm}${spec.unit.toLowerCase()}`, `${expectedNorm} ${spec.unit.toLowerCase()}`]
          : [];
      claimMatches =
        spec !== undefined &&
        (expectedNorm === claimedNorm || expectedWithUnit.includes(claimedNorm));
      if (!claimMatches) {
        violations.push(
          `SPEC_MISMATCH: ${rawField} claimed ${rawClaimedValue}, expected ${spec?.value}`
        );
      }
    } else if (claimType === 'SCORE') {
      groundedVal = prod.scoreSnapshot?.finalScore;
      claimMatches =
        prod.scoreSnapshot !== undefined &&
        prod.scoreSnapshot !== null &&
        Number(rawClaimedValue) === Number(prod.scoreSnapshot.finalScore);
      if (!claimMatches) {
        violations.push(
          `SCORE_MISMATCH: claimed ${rawClaimedValue}, expected ${prod.scoreSnapshot?.finalScore}`
        );
      }
    } else if (claimType === 'BENCHMARK') {
      const bm = prod.benchmarks?.find((b) => b.metricName === rawField);
      groundedVal = bm?.value;
      claimMatches = bm !== undefined && Number(rawClaimedValue) === Number(bm.value);
      if (!claimMatches) {
        violations.push(
          `BENCHMARK_MISMATCH: ${rawField} claimed ${rawClaimedValue}, expected ${bm?.value}`
        );
      }
    } else {
      claimMatches = true;
    }

    if (claimMatches) {
      groundedClaims.push({
        ...c,
        field: rawField || c.field,
        claimedValue: (rawClaimedValue as string | number) ?? c.claimedValue,
        groundedValue: groundedVal,
        isGrounded: true,
      });
    }
  }

  // 5. Synthetic Disclosure Check
  const hasSynthetic =
    validatedCitations.some((c) => c.isSynthetic) ||
    (bundle.products.length > 0 &&
      Object.values(bundle.citations).some((c) => c.isSynthetic));

  let sanitizedAnswer = answerText;
  if (hasSynthetic && !sanitizedAnswer.includes('dữ liệu đo đạc thử nghiệm')) {
    sanitizedAnswer +=
      ' (Lưu ý: Một số chỉ số đo đạc dựa trên dữ liệu đo đạc thử nghiệm/mô phỏng kỹ thuật).';
  }

  if (violations.length > 0) {
    return {
      valid: false,
      violations,
      groundedClaims: [],
      validatedCitations: [],
      fallbackNeeded: true,
      fallbackReason: violations[0],
    };
  }

  return {
    valid: true,
    violations: [],
    groundedClaims,
    validatedCitations,
    sanitizedAnswer,
    fallbackNeeded: false,
  };
}

export function buildDeterministicAnswer(
  bundle: EvidenceBundle,
  reason: string
): AssistantAnswerDto {
  if (bundle.catalogOverview) {
    const overview = bundle.catalogOverview;
    const categories = overview.categories.map((category) =>
      `• **${category.name}** (${category.count} sản phẩm): ${category.examples.map((example) => example.name).join(', ')}`
    );
    return {
      answer: overview.totalProducts > 0
        ? `Shop hiện có **${overview.totalProducts} sản phẩm** đang bán trong ${categories.length} danh mục:\n\n${categories.join('\n')}`
        : 'Hiện shop chưa có sản phẩm nào đang bán.',
      followUpQuestion: overview.totalProducts > 0 ? 'Bạn muốn xem chi tiết danh mục nào?' : undefined,
      citations: overview.categories.flatMap((category) => category.examples.map((example) => bundle.citations[`src_product_${example.id}`])).filter((citation): citation is EvidenceCitation => Boolean(citation)),
      claims: [],
      isGrounded: true,
      fallbackReason: reason,
    };
  }
  if (isGreetingQuery(bundle.query)) {
    return {
      answer:
        'Chào bạn! Mình là Clawd Chef 🦀👨‍🍳 - trợ lý mua sắm AI của Shop QR.\n\n' +
        'Rất vui được hỗ trợ bạn hôm nay! Mình có thể giúp bạn:\n' +
        '• Tìm kiếm sản phẩm phù hợp với nhu cầu và tầm giá\n' +
        '• Tra cứu cấu hình & thông số kỹ thuật niêm yết chính hãng\n' +
        '• So sánh thông số kỹ thuật và kiểm tra tình trạng còn hàng\n\n' +
        'Hôm nay bạn đang quan tâm đến dòng sản phẩm nào (laptop, điện thoại, phụ kiện...)?',
      followUpQuestion: 'Bạn đang tìm thiết bị phục vụ công việc, học tập hay giải trí?',
      citations: [],
      claims: [],
      isGrounded: true,
      fallbackReason: reason,
    };
  }

  if (bundle.products.length === 0) {
    return {
      answer:
        'Dạ hiện tại Clawd Chef chưa tìm thấy sản phẩm nào khớp với tìm kiếm của bạn trong kho hàng. Bạn có thể thử tìm với từ khóa khác (ví dụ: tên loại sản phẩm, tầm giá hoặc thương hiệu) để mình hỗ trợ nhé!',
      followUpQuestion: 'Bạn có muốn tìm kiếm theo khoảng giá hoặc thương hiệu cụ thể nào không?',
      citations: [],
      claims: [],
      isGrounded: true,
      fallbackReason: reason,
    };
  }

  const summaries = bundle.products.map((p) => {
    const formattedPrice = new Intl.NumberFormat('vi-VN').format(Number(p.livePriceVnd));
    const stockStatus = p.liveStock > 0 ? `còn ${p.liveStock} sản phẩm` : 'tạm hết hàng';
    const ramSpec = p.specs.ram?.value ? `RAM ${p.specs.ram.value}${p.specs.ram.unit || 'GB'}` : '';
    const storageSpec = p.specs.storage?.value
      ? `Bộ nhớ ${p.specs.storage.value}${p.specs.storage.unit || 'GB'}`
      : '';
    const scoreStr = p.scoreSnapshot ? `Điểm đánh giá: ${p.scoreSnapshot.finalScore}/100` : '';

    let reviewStr = '';
    if (p.reviews && p.reviews.length > 0) {
      const avg = (p.reviews.reduce((acc, r) => acc + (r.rating || 0), 0) / p.reviews.length).toFixed(1);
      reviewStr = `Đánh giá ${avg}★ (${p.reviews.length} nhận xét)`;
    }

    const details = [ramSpec, storageSpec, scoreStr, reviewStr].filter(Boolean).join(' • ');
    return `• **${p.productName}** (${p.brand}): Giá **${formattedPrice}₫** (${stockStatus})${details ? `\n  - Chi tiết: ${details}` : ''}`;
  });

  const answer = `Dạ, Clawd Chef xin gửi bạn thông tin sản phẩm từ cửa hàng:\n\n${summaries.join('\n\n')}`;

  const productEvidenceIds = new Set(bundle.products.flatMap((product) => product.evidenceIds));
  const defaultCitations = Object.values(bundle.citations).filter(
    (citation) => productEvidenceIds.has(citation.id) &&
      !bundle.revokedSourceIds.includes(citation.id) &&
      (!citation.sourceId || !bundle.revokedSourceIds.includes(citation.sourceId))
  );

  return {
    answer,
    followUpQuestion:
      'Bạn ưu tiên mức giá tiết kiệm hơn, hiệu năng xử lý cao hơn, hay thời lượng pin bền bỉ cho nhu cầu chính của mình?',
    citations: defaultCitations,
    claims: bundle.products.map((p) => ({
      type: 'PRICE',
      claimText: p.livePriceVnd,
      subjectProduct: p.productId,
      field: 'livePriceVnd',
      claimedValue: p.livePriceVnd,
      groundedValue: p.livePriceVnd,
      isGrounded: true,
    })),
    isGrounded: true,
    fallbackReason: reason,
  };
}
