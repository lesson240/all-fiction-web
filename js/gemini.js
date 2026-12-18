// Gemini API (이미지 생성·수정, 세계관 초안). 키는 이 브라우저에만 저장됩니다.
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

async function call(apiKey, model, body) {
  const res = await fetch(`${BASE}/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${j.error?.message || '알 수 없는 오류'}`);
  return j;
}

/** images: [{mime, b64}] → {mime, b64} */
export async function generateImage({ apiKey, model, prompt, images = [], aspect = '9:16' }) {
  const parts = [{ text: prompt }, ...images.map((i) => ({ inline_data: { mime_type: i.mime, data: i.b64 } }))];
  const j = await call(apiKey, model, {
    contents: [{ role: 'user', parts }],
    generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: aspect } },
  });
  const cand = j.candidates?.[0];
  const img = cand?.content?.parts?.find((p) => p.inlineData || p.inline_data);
  if (!img) {
    const why = cand?.finishReason || j.promptFeedback?.blockReason || '이미지 없음';
    throw new Error(`이미지가 만들어지지 않았어요 (${why}). 설명을 바꿔 다시 시도해 주세요.`);
  }
  const d = img.inlineData || img.inline_data;
  return { mime: d.mimeType || d.mime_type || 'image/png', b64: d.data };
}

/** JSON 으로 답하는 텍스트 생성 */
export async function generateJson({ apiKey, model, prompt }) {
  const j = await call(apiKey, model, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.9 },
  });
  const t = j.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '{}';
  return JSON.parse(t);
}
