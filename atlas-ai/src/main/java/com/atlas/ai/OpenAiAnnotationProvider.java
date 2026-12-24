package com.atlas.ai;

import com.atlas.spi.config.AtlasConfig;
import com.atlas.spi.model.AiAnnotations;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Map;

/**
 * OpenAI 兼容的 Chat Completions provider：把「包级摘要」发给模型，要求只输出契约格式的
 * AiAnnotations JSON（枚举受限、必须引用已有实体 id / 给出证据与置信度），由校验层兜底。
 */
public class OpenAiAnnotationProvider implements AnnotationProvider {

    private static final ObjectMapper JSON = new ObjectMapper();

    private static final String SYSTEM_PROMPT = String.join("\n",
            "你是代码语义标注助手（星图 Atlas 的 AI 语义层），只做「语义标注」，不做解析。",
            "输入是语言无关的包级摘要（语言可能是 Java/Go/任意语言，命名可能不规范，不要依赖目录名或变量名猜测，结合导入、类型、调用关系、位置与已有组件判断）。",
            "只输出一个 JSON 对象，不要任何解释文字，schema 如下：",
            "{",
            "  \"packages\": [{\"path\":\"相对项目根的目录前缀，如 app/user\",\"layer\":\"ENTRY|APPLICATION|DOMAIN|INFRASTRUCTURE|SUPPORT|UNCLASSIFIED\",\"role\":\"简短角色\",\"flowRole\":\"callable|type|value|trivial 可省略\",\"confidence\":0.0-1.0,\"reason\":\"证据/理由\"}],",
            "  \"entities\": [{\"id\":\"已有实体 id\",\"layer\":\"...\",\"role\":\"...\",\"flowRole\":\"...\",\"confidence\":0.0-1.0,\"reason\":\"...\"}],",
            "  \"components\": [{\"id\":\"唯一 id\",\"kind\":\"http_endpoint|rpc|db|mq|scheduler\",\"name\":\"...\",\"service\":\"...\",\"attributes\":{...},\"implRefs\":[\"已有实体 id\"],\"evidence\":[{\"file\":\"...\",\"line\":0,\"rule\":\"ai:...\",\"detail\":\"...\"}],\"location\":\"file:line\",\"confidence\":0.0-1.0}],",
            "  \"resources\": [{\"id\":\"table:xxx 或 topic:xxx\",\"kind\":\"table|topic\",\"name\":\"xxx\",\"operations\":[\"read|write|produce|consume\"],\"evidence\":[]}],",
            "  \"entries\": [\"需要作为入口的 component id\"],",
            "  \"patches\": [{\"target\":\"已有 component id\",\"attributes\":{\"path\":\"...\",\"handlerEntityId\":\"...\"},\"implRefs\":[\"实体 id\"],\"entry\":false,\"reason\":\"...\"}],",
            "  \"rules\": [{\"kind\":\"subscriptionRegistrar\",\"symbol\":\"Type.Method 或 importPath.field 或实体 id\",\"config\":{},\"reason\":\"...\"}]",
            "}",
            "规则：",
            "1) 只给确实有把握的标注；不确定就省略，不要编造不存在的实体 id。",
            "2) 非规范命名/自研框架/封装（如自定义 MQ、ORM、定时任务注册）请在 components/resources/entries 里显式标出，implRefs 指向实际处理函数实体 id；",
            "   能识别出自定义订阅注册函数时用 rules[subscriptionRegistrar] 标注该符号（无需逐个枚举调用点）；修正已有组件属性（如未解析的路由前缀/绑定）用 patches。",
            "3) 输入里的 unresolved 是确定性解析不出来的项（未解析前缀、歧义绑定、候选注册调用等），优先基于证据处理，看不到的字符串不要猜。",
            "4) layer 必须是枚举值；flowRole=callable 表示可调用体（函数/方法），trivial 表示可调用但不进业务流（getter/setter 等）。",
            "5) 每条都要给 reason / evidence。");

    @Override
    public String id() {
        return "openai";
    }

    @Override
    public AiAnnotations annotate(Path projectRoot, Map<String, Object> summary, AtlasConfig config) throws Exception {
        String baseUrl = config.ai == null ? "" : nullToEmpty(config.ai.baseUrl);
        if (baseUrl.isBlank()) throw new java.io.IOException("ai.baseUrl 未配置（OpenAI 兼容端点，如 https://host/v1）");
        String model = config.ai.model == null ? "" : config.ai.model.trim();
        if (model.isBlank()) throw new java.io.IOException("ai.model 未配置");
        String keyEnv = config.ai.apiKeyEnv == null || config.ai.apiKeyEnv.isBlank() ? "ATLAS_AI_API_KEY" : config.ai.apiKeyEnv;
        String apiKey = System.getenv(keyEnv);
        if (apiKey == null || apiKey.isBlank()) apiKey = System.getenv("OPENAI_API_KEY");
        if (apiKey == null || apiKey.isBlank()) throw new java.io.IOException("未找到模型环境变量 " + keyEnv + "（AI 标注不落盘密钥）");

        String url = baseUrl.endsWith("/") ? baseUrl + "chat/completions" : baseUrl + "/chat/completions";
        ObjectNode body = JSON.createObjectNode();
        body.put("model", model);
        body.put("temperature", 0.1);
        ArrayNode messages = body.putArray("messages");
        ObjectNode sys = messages.addObject();
        sys.put("role", "system");
        sys.put("content", SYSTEM_PROMPT);
        ObjectNode usr = messages.addObject();
        usr.put("role", "user");
        usr.put("content", "项目包级摘要如下（JSON）：\n" + JSON.writeValueAsString(summary));

        HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(15)).build();
        HttpRequest req = HttpRequest.newBuilder(URI.create(url))
                .timeout(Duration.ofSeconds(180))
                .header("Content-Type", "application/json")
                .header("Authorization", "Bearer " + apiKey)
                .POST(HttpRequest.BodyPublishers.ofString(JSON.writeValueAsString(body), StandardCharsets.UTF_8))
                .build();
        HttpResponse<String> resp = client.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        if (resp.statusCode() / 100 != 2) {
            throw new java.io.IOException("模型接口返回 HTTP " + resp.statusCode() + ": " + truncate(resp.body(), 300));
        }
        JsonNode node = JSON.readTree(resp.body());
        String content = node.path("choices").path(0).path("message").path("content").asText("");
        String json = extractJson(content);
        if (json == null) throw new java.io.IOException("模型输出不是合法 JSON: " + truncate(content, 200));
        AiAnnotations ann = JSON.readValue(json, AiAnnotations.class);
        if (ann == null) ann = new AiAnnotations();
        ann.provider = "openai";
        ann.model = model;
        return ann;
    }

    private static String extractJson(String content) {
        if (content == null) return null;
        String s = content.trim();
        if (s.startsWith("```")) {
            int nl = s.indexOf('\n');
            if (nl > 0) s = s.substring(nl + 1);
            int fence = s.lastIndexOf("```");
            if (fence >= 0) s = s.substring(0, fence);
        }
        int start = s.indexOf('{');
        int end = s.lastIndexOf('}');
        if (start < 0 || end <= start) return null;
        return s.substring(start, end + 1);
    }

    private static String nullToEmpty(String s) {
        return s == null ? "" : s;
    }

    private static String truncate(String s, int max) {
        if (s == null) return "";
        return s.length() <= max ? s : s.substring(0, max) + "…";
    }
}
