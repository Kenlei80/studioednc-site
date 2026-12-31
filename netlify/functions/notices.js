// 공지/블로그 기능 — Netlify Function
// 글 목록은 Netlify Blobs에 저장한다. 작성/삭제는 관리자 비밀번호(ADMIN_PASSWORD 환경변수)로 보호한다.

const { getStore, connectLambda } = require("@netlify/blobs");

function json(body, statusCode = 200) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  };
}

exports.handler = async (event) => {
  // event로부터 Netlify Blobs 연결 정보를 자동으로 읽어온다.
  // 이렇게 하면 NETLIFY_SITE_ID / NETLIFY_AUTH_TOKEN을 수동으로 등록할 필요가 없다.
  connectLambda(event);

  const action = event.queryStringParameters && event.queryStringParameters.action;
  const adminPassword = (process.env.ADMIN_PASSWORD || "").trim();

  function getNoticesStore() {
    return getStore("notices");
  }
  function getImagesStore() {
    return getStore("notice-images");
  }

  async function loadNotices() {
    const data = await getNoticesStore().get("list", { type: "json" });
    return Array.isArray(data) ? data : [];
  }
  async function saveNotices(list) {
    await getNoticesStore().setJSON("list", list);
  }

  // 사진 여러 장: 사진마다 새 id로 저장하고 글에는 id 목록(pics)만 남긴다.
  async function saveImages(id, images) {
    const stamp = Date.now().toString(36);
    return Promise.all(images.map(async (img, i) => {
      const key = `${id}-${stamp}-${i}`;
      await getImagesStore().set(key, String(img).split(",").pop());
      return key;
    }));
  }
  const picsOf = (n) => n.pics || (n.hasImage ? [n.id] : []);
  async function removeImages(keys) {
    await Promise.all(keys.map((key) => getImagesStore().delete(key).catch(() => {})));
  }
  const MAX_PICS = 100;
  const kindOf = (k) => (["story", "still", "event"].includes(k) ? k : "story");

  try {
    if (event.httpMethod === "GET" && action === "list") {
      const notices = await loadNotices();
      notices.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
      return json({ items: notices });
    }

    if (event.httpMethod === "GET" && action === "image") {
      const id = event.queryStringParameters && event.queryStringParameters.id;
      if (!id) return json({ error: "id가 필요합니다." }, 400);
      const b64 = await getImagesStore().get(id, { type: "text" });
      if (!b64) return { statusCode: 404, body: "not found" };
      return {
        statusCode: 200,
        headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" },
        body: b64,
        isBase64Encoded: true,
      };
    }

    if (event.httpMethod === "POST" && action === "add") {
      const incoming = JSON.parse(event.body || "{}");
      if (!adminPassword) return json({ error: "관리자 비밀번호(ADMIN_PASSWORD)가 서버에 설정되어 있지 않습니다." }, 500);
      if ((incoming.password || "") !== adminPassword) return json({ error: "비밀번호가 올바르지 않습니다." }, 401);
      const title = (incoming.title || "").trim();
      if (!title) return json({ error: "제목을 입력해주세요." }, 400);
      const notices = await loadNotices();
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const images = Array.isArray(incoming.images) ? incoming.images : incoming.image ? [incoming.image] : [];
      const pics = await saveImages(id, images);
      const item = {
        id,
        kind: kindOf(incoming.kind),
        title,
        body: (incoming.body || "").trim(),
        url: (incoming.url || "").trim(),
        pics,
        hasImage: pics.length > 0,
        created_at: new Date().toISOString(),
      };
      notices.push(item);
      await saveNotices(notices);
      return json({ ok: true, item });
    }

    if (event.httpMethod === "POST" && action === "edit") {
      const incoming = JSON.parse(event.body || "{}");
      if (!adminPassword) return json({ error: "관리자 비밀번호(ADMIN_PASSWORD)가 서버에 설정되어 있지 않습니다." }, 500);
      if ((incoming.password || "") !== adminPassword) return json({ error: "비밀번호가 올바르지 않습니다." }, 401);
      const title = (incoming.title || "").trim();
      if (!title) return json({ error: "제목을 입력해주세요." }, 400);
      const notices = await loadNotices();
      const item = notices.find((n) => n.id === incoming.id);
      if (!item) return json({ error: "글을 찾을 수 없습니다." }, 404);
      // pics = 남길 사진 id, images = 새로 더할 사진. 사진이 많으면 여러 번에 나눠 온다.
      const before = picsOf(item);
      const kept = Array.isArray(incoming.pics) ? before.filter((k) => incoming.pics.includes(k)) : before;
      const images = Array.isArray(incoming.images) ? incoming.images : [];
      if (kept.length + images.length > MAX_PICS) return json({ error: `사진은 한 글에 ${MAX_PICS}장까지입니다.` }, 400);
      const added = await saveImages(item.id, images);
      Object.assign(item, {
        kind: kindOf(incoming.kind || item.kind),
        title,
        body: (incoming.body || "").trim(),
        url: (incoming.url || "").trim(),
        pics: [...kept, ...added],
      });
      item.hasImage = item.pics.length > 0;
      await saveNotices(notices);
      await removeImages(before.filter((k) => !kept.includes(k)));
      return json({ ok: true, item });
    }

    if (event.httpMethod === "POST" && action === "delete") {
      const incoming = JSON.parse(event.body || "{}");
      if (!adminPassword) return json({ error: "관리자 비밀번호(ADMIN_PASSWORD)가 서버에 설정되어 있지 않습니다." }, 500);
      if ((incoming.password || "") !== adminPassword) return json({ error: "비밀번호가 올바르지 않습니다." }, 401);
      if (!incoming.id) return json({ error: "id가 필요합니다." }, 400);
      let notices = await loadNotices();
      const target = notices.find((n) => n.id === incoming.id);
      notices = notices.filter((n) => n.id !== incoming.id);
      await saveNotices(notices);
      if (target) await removeImages(picsOf(target));
      return json({ ok: true });
    }

    return json({ error: "not found" }, 404);
  } catch (e) {
    return json({ error: String(e && e.stack ? e.stack : e) }, 500);
  }
};
