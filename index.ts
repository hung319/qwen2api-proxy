const PORT = 3000;
const PROXY_API_KEY = "sk-my-secret-key"; 
const DATA_FILE = "tokens.json";
const BASE_URL = "https://qwen.aikit.club/v1";

// Regex để tìm và xóa đoạn <details>...</details> chứa Request/Response ID
const ID_CLEANER_REGEX = /<details>[\s\S]*?Response ID:[\s\S]*?<\/details>/g;

interface Token {
  access_token: string;
  is_alive: boolean;
  last_used: number;
}

async function loadTokens(): Promise<Token[]> {
  const file = Bun.file(DATA_FILE);
  return (await file.exists()) ? await file.json() : [];
}

async function saveTokens(tokens: Token[]) {
  await Bun.write(DATA_FILE, JSON.stringify(tokens, null, 2));
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    // 1. Kiểm tra Proxy Key
    if (req.headers.get("Authorization") !== `Bearer ${PROXY_API_KEY}`) {
      return new Response("Unauthorized", { status: 401 });
    }

    const url = new URL(req.url);
    const targetUrl = `${BASE_URL}${url.pathname.replace("/v1", "")}${url.search}`;

    // 2. Chọn Token
    const tokens = await loadTokens();
    let selectedToken = tokens.filter(t => t.is_alive).sort((a, b) => a.last_used - b.last_used)[0];
    if (!selectedToken) return new Response("No tokens", { status: 503 });
    selectedToken.last_used = Date.now();

    // 3. Forward Request
    const forward = async (tokenKey: string) => {
      const headers = new Headers(req.headers);
      headers.set("Authorization", `Bearer ${tokenKey}`);
      headers.delete("host");
      return fetch(targetUrl, {
        method: req.method,
        headers,
        body: req.method === "POST" ? await req.clone().arrayBuffer() : undefined
      });
    };

    let response = await forward(selectedToken.access_token);

    // 4. Xử lý dữ liệu trả về (Lọc bỏ ID)
    const contentType = response.headers.get("content-type") || "";

    // TRƯỜNG HỢP 1: STREAMING (Dành cho Chat chạy chữ)
    if (contentType.includes("text/event-stream")) {
      const { readable, writable } = new TransformStream({
        transform(chunk, controller) {
          const text = new TextDecoder().decode(chunk);
          // Loại bỏ đoạn ID rườm rà trong từng mảnh dữ liệu
          const cleaned = text.replace(ID_CLEANER_REGEX, "");
          controller.enqueue(new TextEncoder().encode(cleaned));
        }
      });
      response.body?.pipeTo(writable);
      return new Response(readable, { headers: { "Content-Type": "text/event-stream" } });
    }

    // TRƯỜNG HỢP 2: JSON TĨNH (Dành cho request thường)
    if (contentType.includes("application/json")) {
      let text = await response.text();
      // Xóa sạch dấu vết ID trong chuỗi JSON
      const cleanedText = text.replace(ID_CLEANER_REGEX, "");
      return new Response(cleanedText, {
        headers: { "Content-Type": "application/json" }
      });
    }

    // Các trường hợp khác (Ảnh, Video...)
    return response;
  },
});

console.log(`🚀 Proxy "Sạch Sẽ" đang chạy tại Port: ${PORT}`);
