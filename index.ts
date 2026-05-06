// Cấu hình
const PORT = 3000;
const PROXY_API_KEY = "sk-my-secret-key"; // Key của riêng bạn để bảo vệ proxy
const DATA_FILE = "tokens.json";
const BASE_URL = "https://qwen.aikit.club/v1";

interface Token {
  access_token: string;
  is_alive: boolean;
  last_used: number;
}

// --- QUẢN LÝ TOKEN ---
async function loadTokens(): Promise<Token[]> {
  const file = Bun.file(DATA_FILE);
  if (!(await file.exists())) return [];
  const tokens = await file.json();
  return tokens.map((t: any) => ({ ...t, last_used: t.last_used || 0 }));
}

async function saveTokens(tokens: Token[]) {
  await Bun.write(DATA_FILE, JSON.stringify(tokens, null, 2));
}

async function refreshToken(tokenStr: string): Promise<string | null> {
  console.log(`[Refresh] Đang làm mới token...`);
  try {
    const res = await fetch(`${BASE_URL}/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: tokenStr })
    });
    if (res.ok) {
      const data: any = await res.json();
      return data.access_token;
    }
  } catch (e) {
    console.error("[Refresh Error]", e);
  }
  return null;
}

// --- SERVER ---
const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    // 1. Kiểm tra API Key của Proxy
    const authHeader = req.headers.get("Authorization");
    if (authHeader !== `Bearer ${PROXY_API_KEY}`) {
      return new Response(JSON.stringify({ error: "Unauthorized: Invalid Proxy API Key" }), { 
        status: 401, 
        headers: { "Content-Type": "application/json" } 
      });
    }

    // 2. Lấy Path và Query từ request gốc
    const url = new URL(req.url);
    const targetPath = url.pathname; // Ví dụ: /v1/chat/completions hoặc /v1/models
    const targetUrl = `${BASE_URL}${targetPath.replace("/v1", "")}${url.search}`;

    // 3. Chọn Token
    const tokens = await loadTokens();
    let availableTokens = tokens.filter(t => t.is_alive);
    if (availableTokens.length === 0) {
      return new Response(JSON.stringify({ error: "No alive tokens in pool" }), { status: 503 });
    }
    
    let selectedToken = availableTokens.sort((a, b) => a.last_used - b.last_used)[0];
    selectedToken.last_used = Date.now();

    // 4. Hàm thực hiện Forward Request
    const forwardRequest = async (tokenKey: string) => {
      // Clone lại request body vì nó chỉ được đọc 1 lần
      const body = (req.method === "GET" || req.method === "DELETE") ? undefined : await req.clone().arrayBuffer();
      
      const headers = new Headers(req.headers);
      headers.set("Authorization", `Bearer ${tokenKey}`);
      headers.delete("host"); // Tránh lỗi header từ client

      return fetch(targetUrl, {
        method: req.method,
        headers: headers,
        body: body
      });
    };

    let response = await forwardRequest(selectedToken.access_token);

    // 5. Tự động Refresh nếu gặp lỗi 401
    if (response.status === 401 && targetPath !== "/v1/refresh") {
      const newToken = await refreshToken(selectedToken.access_token);
      if (newToken) {
        selectedToken.access_token = newToken;
        await saveTokens(tokens);
        response = await forwardRequest(newToken);
      } else {
        selectedToken.is_alive = false;
        await saveTokens(tokens);
      }
    }

    // 6. Xử lý Trả về (Hỗ trợ Stream & Binary cho ảnh/video)
    const contentType = response.headers.get("content-type") || "";
    
    // Nếu là stream hoặc các tệp lớn, dùng cơ chế pipe
    return new Response(response.body, {
      status: response.status,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-cache",
        "Access-Control-Allow-Origin": "*" // Hỗ trợ CORS nếu bạn dùng trên Web
      }
    });
  },
});

console.log(`
✅ Qwen Full Proxy is Running!
- Port: ${PORT}
- Proxy Key: ${PROXY_API_KEY}
- Target: ${BASE_URL}
`);
