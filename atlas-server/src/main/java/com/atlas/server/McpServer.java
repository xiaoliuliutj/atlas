package com.atlas.server;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * MCP stdio 服务（JSON-RPC 2.0，按行分隔）：initialize / tools/list / tools/call / ping。
 * 工具与 HTTP 同源（同一个 AtlasService，同一套契约 DTO）。
 */
public class McpServer {
    private final AtlasService service;
    private final ObjectMapper mapper = new ObjectMapper();

    public McpServer(AtlasService service) {
        this.service = service;
    }

    public void serve(InputStream in, PrintStream out) throws IOException {
        BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
        String line;
        while ((line = reader.readLine()) != null) {
            line = line.trim();
            if (line.isEmpty()) continue;
            Object id = null;
            try {
                Map<String, Object> req = mapper.readValue(line, new TypeReference<Map<String, Object>>() {
                });
                id = req.get("id");
                String method = s(req.get("method"));
                if (id == null && method != null && method.startsWith("notifications/")) continue;
                Map<String, Object> resp = new LinkedHashMap<>();
                resp.put("jsonrpc", "2.0");
                resp.put("id", id);
                try {
                    resp.put("result", dispatch(method, req));
                } catch (Exception e) {
                    resp.put("error", errorObj(-32000, e.getMessage() == null ? e.toString() : e.getMessage()));
                }
                write(out, resp);
            } catch (Exception e) {
                Map<String, Object> resp = new LinkedHashMap<>();
                resp.put("jsonrpc", "2.0");
                resp.put("id", id);
                resp.put("error", errorObj(-32700, "parse error"));
                write(out, resp);
            }
        }
    }

    private Map<String, Object> errorObj(int code, String msg) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("code", code);
        m.put("message", msg);
        return m;
    }

    @SuppressWarnings("unchecked")
    private Object dispatch(String method, Map<String, Object> req) throws Exception {
        if (method == null) throw new IllegalArgumentException("missing method");
        Map<String, Object> params = req.get("params") instanceof Map<?, ?> m
                ? (Map<String, Object>) m : new LinkedHashMap<>();
        switch (method) {
            case "initialize": {
                Map<String, Object> result = new LinkedHashMap<>();
                Object pv = params.get("protocolVersion");
                result.put("protocolVersion", pv == null ? "2024-11-05" : pv);
                Map<String, Object> caps = new LinkedHashMap<>();
                caps.put("tools", new LinkedHashMap<>());
                result.put("capabilities", caps);
                Map<String, Object> info = new LinkedHashMap<>();
                info.put("name", "atlas");
                info.put("version", "0.1.0");
                result.put("serverInfo", info);
                return result;
            }
            case "ping":
                return new LinkedHashMap<>();
            case "tools/list": {
                Map<String, Object> result = new LinkedHashMap<>();
                result.put("tools", tools());
                return result;
            }
            case "tools/call": {
                String name = s(params.get("name"));
                Map<String, Object> args = params.get("arguments") instanceof Map<?, ?> am
                        ? (Map<String, Object>) am : new LinkedHashMap<>();
                Object data;
                switch (name == null ? "" : name) {
                    case "atlas_overview" -> data = service.overview();
                    case "atlas_list_flows" -> {
                        List<String> ids = listArg(args.get("ids"));
                        data = service.listFlows(ids.isEmpty() ? null : new java.util.LinkedHashSet<>(ids),
                                s(args.get("domain")), s(args.get("kind")), s(args.get("readWrite")));
                    }
                    case "atlas_get_flow" -> {
                        String id = s(args.get("id"));
                        data = service.getFlowDetail(id);
                        if (data == null) throw new IllegalArgumentException("flow not found: " + id);
                    }
                    case "atlas_get_node" -> {
                        String id = s(args.get("id"));
                        data = service.nodeDetail(id);
                        if (data == null) throw new IllegalArgumentException("node not found: " + id);
                    }
                    case "atlas_search" -> data = service.search(s(args.get("q")));
                    case "atlas_get_context" -> data = service.context(listArg(args.get("ids")));
                    case "atlas_get_history" -> {
                        String id = s(args.get("id"));
                        data = service.history(id);
                        if (data == null) throw new IllegalArgumentException("node not found: " + id);
                    }
                    case "atlas_get_impact" -> {
                        String id = s(args.get("id"));
                        Object d = service.impact(id, parseIntOr(args.get("depth"), 3));
                        if (d == null) throw new IllegalArgumentException("node not found: " + id);
                        data = d;
                    }
                    case "atlas_get_related" -> {
                        String id = s(args.get("id"));
                        data = service.related(id);
                        if (data == null) throw new IllegalArgumentException("node not found: " + id);
                    }
                    case "atlas_list_changes" -> data = service.changesView();
                    case "atlas_list_virtual" -> data = service.virtualRefs();
                    default -> throw new IllegalArgumentException("unknown tool: " + name);
                }
                Map<String, Object> result = new LinkedHashMap<>();
                List<Map<String, Object>> content = new ArrayList<>();
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("type", "text");
                item.put("text", mapper.writeValueAsString(data));
                content.add(item);
                result.put("content", content);
                result.put("isError", false);
                return result;
            }
            default:
                throw new IllegalArgumentException("unknown method: " + method);
        }
    }

    private List<Map<String, Object>> tools() {
        List<Map<String, Object>> out = new ArrayList<>();
        out.add(tool("atlas_overview", "项目总览：服务/语言/组件/业务流统计", Map.of()));
        out.add(tool("atlas_list_flows", "业务流列表，可按 domain / kind / ids 筛选", Map.of(
                "domain", Map.of("type", "string"),
                "kind", Map.of("type", "string"),
                "ids", Map.of("type", "array", "items", Map.of("type", "string")))));
        out.add(tool("atlas_get_flow", "单条业务流详情（节点、组件、边、证据）", Map.of(
                "id", Map.of("type", "string"))));
        out.add(tool("atlas_get_node", "节点详情（实体或组件，含所属业务流与证据）", Map.of(
                "id", Map.of("type", "string"))));
        out.add(tool("atlas_search", "检索业务流 / 实体 / 组件 / 资源", Map.of(
                "q", Map.of("type", "string"))));
        out.add(tool("atlas_get_context", "给 AI 的上下文包（v0 草案）", Map.of(
                "ids", Map.of("type", "array", "items", Map.of("type", "string")))));
        out.add(tool("atlas_get_history", "变更历史：节点所在文件的 Git 提交 + 功能级变更", Map.of(
                "id", Map.of("type", "string"))));
        out.add(tool("atlas_get_impact", "影响面：反向依赖（调用方/子类/入口）与波及业务流", Map.of(
                "id", Map.of("type", "string"),
                "depth", Map.of("type", "integer"))));
        out.add(tool("atlas_get_related", "关联：虚索引软引用 + 所在业务流", Map.of(
                "id", Map.of("type", "string"))));
        out.add(tool("atlas_list_changes", "变更视图：功能级变更 + Git 实现级变更", Map.of()));
        out.add(tool("atlas_list_virtual", "虚索引列表：change_pair / concept / note", Map.of()));
        return out;
    }

    private int parseIntOr(Object o, int dflt) {
        try {
            return Integer.parseInt(String.valueOf(o));
        } catch (Exception e) {
            return dflt;
        }
    }

    private Map<String, Object> tool(String name, String desc, Map<String, Object> props) {
        Map<String, Object> t = new LinkedHashMap<>();
        t.put("name", name);
        t.put("description", desc);
        Map<String, Object> schema = new LinkedHashMap<>();
        schema.put("type", "object");
        schema.put("properties", props);
        t.put("inputSchema", schema);
        return t;
    }

    private String s(Object o) {
        return o == null ? null : String.valueOf(o);
    }

    private List<String> listArg(Object o) {
        List<String> out = new ArrayList<>();
        if (o instanceof List<?> l) {
            for (Object x : l) if (x != null) out.add(String.valueOf(x));
        } else if (o instanceof String str && !str.isBlank()) {
            out.addAll(Arrays.asList(str.split(",")));
        }
        return out;
    }

    private void write(PrintStream out, Object obj) throws IOException {
        out.println(mapper.writeValueAsString(obj));
        out.flush();
    }
}
