// Output Language Contract, Script-Drift Validator & Targeted Field Repair
// Prevents foreign-language mirroring (e.g. Japanese X Articles staying in Japanese when target is zh-CN)
// while preserving literal prompts, code, commands, filenames, and verbatim quotes.

import { completeUnified } from './llm-client.mjs'

export function matchGlossaryForText (glossary = [], sourceText = '') {
  if (!Array.isArray(glossary) || glossary.length === 0) return []
  const hay = String(sourceText || '').toLowerCase()
  if (!hay) return glossary.slice(0, 20)
  return glossary.filter(g => g?.term && hay.includes(String(g.term).toLowerCase())).slice(0, 30)
}

export function buildLanguageContract ({ language = 'zh-CN', translateTitle = true, glossary = [], sourceText = '' } = {}) {
  const matchedGlossary = matchGlossaryForText(glossary, sourceText)
  const glossaryBlock = matchedGlossary.length > 0
    ? '\n- **固定译法（严格遵守）**：' + matchedGlossary.map(g => `\`${g.term}\` → ${g.translation}`).join('；')
    : ''

  if (language === 'en') {
    const titleRule = translateTitle
      ? '- **Title translation**: Output a natural, accurate English `title` in JSON (do NOT leave Japanese/Chinese titles untranslated).'
      : '- **Title**: Keep the original title in `title`.'
    return {
      systemRules: [
        '【OUTPUT LANGUAGE CONTRACT — English (en)】',
        '- ALL generated fields (`title`, `tldr`, `thesis`, `supports`, `heading`, `prose`, `claims`, `stance`, `caption`, `translation`, `limits`, `takeaways`, `data` context) MUST be written in clear, natural English — even when the source is Chinese, Japanese, or Korean.',
        titleRule,
        '- **Translate explanations, preserve literals**: Keep exact prompts, weight syntax (e.g. `(from behind:1.3)`), CLI commands, file paths, parameter names, and model filenames verbatim inside inline code ticks `` `...` ``. Keep product/tool names (e.g. `ADetailer`, `ComfyUI`) verbatim.',
        '- **Verbatim quotes**: Keep `quote` / `quotes[].text` in the exact original source language verbatim, and ALWAYS provide an accurate English `translation` whenever the original quote is not in English.',
        '- **Never mirror source language**: Double-check every non-quote field before emitting JSON so zero Chinese/Japanese/Korean prose leaks outside quotes.' + glossaryBlock
      ].join('\n'),
      trailingReminder: '\n\n[FINAL LANGUAGE CHECK: Output ALL generated prose, headings, TL;DR, takeaways, captions, and translated title in clear English. Keep literal prompts/commands in inline code and verbatim quotes in their original language with English `translation`.]'
    }
  }

  if (language === 'source') {
    return {
      systemRules: [
        '【OUTPUT LANGUAGE CONTRACT — Keep Source Language】',
        '- Write generated headings, TL;DR, and prose in the SAME primary language as the source material.',
        '- Preserve literal prompts, commands, code, paths, and model filenames inside inline code ticks `` `...` ``.' + glossaryBlock
      ].join('\n'),
      trailingReminder: '\n\n[FINAL CHECK: Keep the same language as the source material, and output strictly valid JSON.]'
    }
  }

  // Default: zh-CN (Simplified Chinese)
  const titleRule = translateTitle
    ? '- **标题翻译**：JSON 中必须输出自然准确的**简体中文** `title`（例如将日文/英文原标题译为地道中文，保留关键英文产品/模型名与编号，禁止直接照抄整句日文或英文原标题）。'
    : '- **标题**：保留原标题不变。'

  return {
    systemRules: [
      '【输出语言硬契约 — 简体中文（zh-CN）】',
      '- 无论原始材料是**日语、英语、韩语**还是其他外语，所有由你撰写的字段（`title`、`tldr`、`thesis`、`supports`、`heading`、`prose`、`argument`、`why`、`claims`、`stance`、`caption`、`translation`、`limits`、`takeaways`、`data` 语境与指标说明）**必须 100% 使用自然流畅的简体中文**！严禁被日文/英文原文带偏而沿用外语撰写正文或小标题！',
      titleRule,
      '- **只翻译说明，不翻译字面量**：原文里的英文/外语提示词标签（如 `(from behind:1.3), (facing away:1.2), back`）、命令、代码、路径、参数名、模型文件名必须**原样保留并放进 `` `行内代码` ``**；工具/产品名（如 ADetailer、ComfyUI、SWE-agent）原样保留；作者用日文/英文写的解释与步骤说明必须完整译为地道中文（例如日文“イヤリング”译为“耳环”，不要替作者硬编英文标签）。',
      '- **引语规范**：`quote` / `quotes[].text` 永远逐字保留原文语言，只要原文不是简体中文就**必须填写准确流畅的简体中文 `translation`**。',
      '- **输出前自检**：生成 JSON 前逐字段核对，确保除逐字引语与行内代码外，绝无成句日文假名、韩文或大段英文叙述泄漏！' + glossaryBlock
    ].join('\n'),
    trailingReminder: '\n\n【最终语言强校验】：上方原始素材可能包含日语/英语等外语，请务必先彻底理解，再**100% 用简体中文**撰写 JSON 中的 `title`、`tldr`、`heading`、`prose`、`supports`、`caption`、`translation` 等全部生成字段（仅逐字引语与行内代码字面量保留原文），严禁输出日文叙述！'
  }
}

export function stripCodeAndUrls (text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    // Ignore short quoted foreign titles/terms in corner brackets (e.g. 「キャラ設計シート」)
    .replace(/[「『][^」』\n]{1,24}[」』]/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
}

export function scriptStats (text) {
  const clean = stripCodeAndUrls(text)
  const count = re => (clean.match(re) || []).length
  const letters = count(/\p{L}/gu)
  const han = count(/\p{Script=Han}/gu)
  const kana = count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)
  const hangul = count(/\p{Script=Hangul}/gu)
  const latin = count(/\p{Script=Latin}/gu)
  return { letters, han, kana, hangul, latin }
}

function checkTextAgainstTarget (text, targetLang, { isTitle = false } = {}) {
  const st = scriptStats(text)
  const minLetters = isTitle ? 6 : 20
  if (st.letters < minLetters) return null

  if (targetLang === 'zh-CN') {
    if (st.kana >= 4 && st.kana / st.letters >= 0.05) {
      return `检测到日文假名泄漏（假名 ${st.kana}/${st.letters} = ${Math.round((st.kana / st.letters) * 100)}%）`
    }
    if (st.hangul >= 4 && st.hangul / st.letters >= 0.05) {
      return `检测到韩文泄漏（韩文 ${st.hangul}/${st.letters}）`
    }
    if (!isTitle && st.letters >= 45 && st.han / st.letters < 0.22 && st.latin / st.letters > 0.65) {
      return `检测到正文大段拉丁/英文未翻译（汉字占比仅 ${Math.round((st.han / st.letters) * 100)}%）`
    }
    if (isTitle && st.letters >= 14 && st.han === 0 && st.latin / st.letters > 0.8) {
      return `标题未翻译为简体中文（纯英文 ${st.latin} 字符）`
    }
    return null
  }

  if (targetLang === 'en') {
    const cjk = st.han + st.kana + st.hangul
    if (cjk >= 4 && cjk / st.letters >= 0.1) {
      return `Detected non-English CJK prose leak (${cjk}/${st.letters} = ${Math.round((cjk / st.letters) * 100)}%)`
    }
    return null
  }

  return null
}

// Walk allowlisted generated prose fields (NEVER touches originalTitle, verbatim quotes, author, URLs)
function collectCardGeneratedFields (card, { includeTitle = true } = {}) {
  const fields = []
  const push = (fieldPath, val, isTitle = false) => {
    if (typeof val === 'string' && val.trim()) {
      fields.push({ path: fieldPath, text: val, isTitle })
    }
  }

  if (includeTitle) push('title', card.title, true)
  push('tldr', card.tldr)
  push('guide', card.guide)
  if (card.thesis && typeof card.thesis === 'object') {
    push('thesis.text', card.thesis.text)
    ;(card.thesis.supports || []).forEach((s, i) => push(`thesis.supports.${i}`, s))
  } else if (typeof card.thesis === 'string') {
    push('thesis', card.thesis)
  }
  if (card.verdict) push('verdict.text', card.verdict.text)
  if (card.op) {
    push('op.summary', card.op.summary)
    push('op.quoteTranslation', card.op.quoteTranslation)
  }
  ;(card.takeaways || []).forEach((t, i) => push(`takeaways.${i}.text`, typeof t === 'string' ? t : t?.text))
  ;(card.sections || []).forEach((s, i) => {
    push(`sections.${i}.heading`, s.heading, true)
    push(`sections.${i}.prose`, s.prose)
  })
  ;(card.frames || []).forEach((f, i) => push(`frames.${i}.caption`, f.caption))
  ;(card.stances || []).forEach((st, i) => {
    push(`stances.${i}.label`, st.label, true)
    push(`stances.${i}.argument`, st.argument)
    ;(st.evidence || []).forEach((ev, j) => push(`stances.${i}.evidence.${j}.translation`, ev.translation))
  })
  if (card.strongest_counter) push('strongest_counter.why', card.strongest_counter.why)
  ;(card.practical || []).forEach((p, i) => push(`practical.${i}.text`, p.text))
  ;(card.open_questions || []).forEach((q, i) => push(`open_questions.${i}`, q))
  ;(card.chain || []).forEach((c, i) => {
    push(`chain.${i}.heading`, c.heading, true)
    push(`chain.${i}.prose`, c.prose)
  })
  ;(card.self_reported || []).forEach((sr, i) => push(`self_reported.${i}.text`, sr.text))
  ;(card.replies || []).forEach((r, i) => push(`replies.${i}.text`, r.text))
  ;(card.quotes || []).forEach((q, i) => push(`quotes.${i}.translation`, q.translation))
  ;(card.data || []).forEach((d, i) => push(`data.${i}.context`, d.context))
  ;(card.data_points || []).forEach((d, i) => push(`data_points.${i}.context`, d.context))
  ;(card.qa || []).forEach((q, i) => {
    push(`qa.${i}.q`, q.q)
    push(`qa.${i}.a`, q.a)
  })
  push('stance', card.stance)
  push('limits', card.limits)
  return fields
}

function setByPath (obj, dottedPath, value) {
  const parts = dottedPath.split('.')
  let cur = obj
  for (let i = 0; i < parts.length - 1; i++) {
    const key = /^\d+$/.test(parts[i]) ? Number(parts[i]) : parts[i]
    if (cur == null || cur[key] === undefined) return false
    cur = cur[key]
  }
  const last = /^\d+$/.test(parts[parts.length - 1]) ? Number(parts[parts.length - 1]) : parts[parts.length - 1]
  if (cur == null || cur[last] === undefined) return false
  cur[last] = value
  return true
}

export function validateCardLanguage (card, targetLang = 'zh-CN', { translateTitle = true } = {}) {
  if (!targetLang || targetLang === 'source') {
    return { ok: true, offendingFields: [], combinedStats: { letters: 0, han: 0, kana: 0, hangul: 0, latin: 0 } }
  }
  const fields = collectCardGeneratedFields(card, { includeTitle: translateTitle })
  const offendingFields = []

  for (const f of fields) {
    const reason = checkTextAgainstTarget(f.text, targetLang, { isTitle: f.isTitle })
    if (reason) offendingFields.push({ path: f.path, text: f.text, reason })
  }

  const combinedText = fields.filter(f => !f.isTitle).map(f => f.text).join('\n')
  const combinedStats = scriptStats(combinedText)
  if (offendingFields.length === 0) {
    const combinedReason = checkTextAgainstTarget(combinedText, targetLang, { isTitle: false })
    if (combinedReason) {
      for (const f of fields) {
        if (f.text.length >= 20) offendingFields.push({ path: f.path, text: f.text, reason: combinedReason })
      }
    }
  }

  return { ok: offendingFields.length === 0, offendingFields, combinedStats }
}

/**
 * Targeted single-pass repair: translates ONLY offending prose fields back into targetLang
 * without re-sending the entire raw evidence bundle!
 */
export async function repairCardLanguage (card, offendingFields, targetLang, llmCfg, { glossary = [] } = {}) {
  if (!offendingFields.length || targetLang === 'source') return { card, repaired: false }

  const fieldsMap = {}
  for (const item of offendingFields) {
    fieldsMap[item.path] = item.text
  }

  const targetName = targetLang === 'en' ? 'clear, natural English' : '自然流畅的简体中文'
  const matched = matchGlossaryForText(glossary, Object.values(fieldsMap).join('\n'))
  const glossaryNote = matched.length > 0
    ? `\n固定译法：${matched.map(g => `${g.term} → ${g.translation}`).join('；')}`
    : ''

  const system = [
    `你是一位精准的技术翻译校对专家。下方 JSON 的每个值都意外包含了未翻译的外语叙述，请将每个值完整、准确地翻译改写为 ${targetName}。`,
    '严格要求：',
    '1. 必须保留完全相同的 JSON key，不得增删 key，不得返回空字符串；',
    '2. 保留所有数字、百分比、专有名词（如 ADetailer、ComfyUI、SWE-bench），以及行内代码 `` `...` `` 里的英文提示词/命令/参数原样不动；',
    '3. 保留原有 Markdown 结构（如小标题、列表、加粗、表格），严禁遗漏任何技术细节或数值。' + glossaryNote,
    '4. 严格输出合法 JSON：{"fields": {"<原key>": "<译后文本>"}}'
  ].join('\n')

  const prompt = JSON.stringify({ targetLanguage: targetLang, fields: fieldsMap }, null, 2)

  const { parsed } = await completeUnified({
    system,
    prompt,
    jsonMode: true,
    temperature: 0.1,
    maxTokens: 16384,
    preferredProvider: llmCfg.provider || 'opencode-go',
    opencodeModel: llmCfg.opencodeModel || 'opencode-go/deepseek-v4.1-flash',
    opencodeFallbackModel: llmCfg.opencodeFallbackModel || 'opencode-go/gemini-4-argon',
    openrouterModel: llmCfg.openrouterModel || 'google/gemini-3.8-flash',
    allowPaidFallback: llmCfg.allowPaidFallback !== false,
    timeoutMs: Math.min(llmCfg.timeoutMs || 240000, 180000)
  })

  const repairedMap = parsed?.fields && typeof parsed.fields === 'object' ? parsed.fields : parsed
  const updated = JSON.parse(JSON.stringify(card))
  let count = 0
  for (const key of Object.keys(fieldsMap)) {
    const val = repairedMap?.[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      if (setByPath(updated, key, val.trim())) count++
    }
  }
  // Keep derived tldr aligned with thesis/verdict when repaired
  if (updated.kind === 'article' && updated.thesis?.text && repairedMap?.['thesis.text']) {
    updated.tldr = updated.thesis.text
  } else if (updated.kind === 'discussion' && updated.verdict?.text && repairedMap?.['verdict.text']) {
    updated.tldr = updated.verdict.text
  }
  return { card: updated, repaired: count > 0, repairedCount: count }
}
