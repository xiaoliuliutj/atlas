package com.atlas.server;

import com.atlas.contract.ApiResponse;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;

/**
 * 本地 HTTP API（JDK 内置 HttpServer）：127.0.0.1:47890/api/v0/...
 */
public class HttpApiServer {
    private final AtlasService service;
    private final String host;
    private final int port;
    private final RescanHandler rescanHandler;
    private final ObjectMapper mapper = new ObjectMapper();
    private HttpServer server;

    public HttpApiServer(AtlasService service, String host, int port, RescanHandler rescanHandler) {
        this.service = service;
        this.host = host == null ? "127.0.0.1" : host;
        this.port = port;
        this.rescanHandler = rescanHandler;
    }

    public void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress(host, port), 0);
        server.createContext("/", this::handle);
        server.setExecutor(Executors.newFixedThreadPool(4));
        server.start();
    }

    public void stop() {
        if (server != null) server.stop(0);
    }

    public int port() {
        return server == null ? port : server.getAddress().getPort();
    }

    private void handle(HttpExchange ex) throws IOException {
        try {
            String method = ex.getRequestMethod();
            String path = ex.getRequestURI().getRawPath();
            Map<String, String> query = parseQuery(ex.getRequestURI().getRawQuery());
            if (!path.startsWith("/api/")) {
                if ("GET".equals(method) && serveStatic(ex, path)) return;
                sendJson(ex, 404, err("not_found"));
                return;
            }
            String rest = path.substring("/api/v0".length());
            if (!path.startsWith("/api/v0")) {
                sendJson(ex, 404, err("not_found"));
                return;
            }
            if (rest.equals("/overview") && "GET".equals(method)) {
                sendJson(ex, 200, new ApiResponse<>(service.overview()));
                return;
            }
            if (rest.equals("/flows") && "GET".equals(method)) {
                Set<String> ids = AtlasService.parseCsv(query.get("ids"));
                Object data = service.listFlows(ids.isEmpty() ? null : ids, query.get("domain"), query.get("kind"), query.get("readWrite"));
                sendJson(ex, 200, new ApiResponse<>(data));
                return;
            }
            if (rest.equals("/flows/graph") && "GET".equals(method)) {
                List<String> ids = AtlasService.parseCsvList(query.get("ids"));
                sendJson(ex, 200, new ApiResponse<>(service.flowGraph(ids)));
                return;
            }
            if (rest.startsWith("/flows/") && "GET".equals(method)) {
                String id = decode(rest.substring("/flows/".length()));
                Object data = service.getFlowDetail(id);
                if (data == null) sendJson(ex, 404, err("flow_not_found"));
                else sendJson(ex, 200, new ApiResponse<>(data));
                return;
            }
            if (rest.startsWith("/nodes/") && "GET".equals(method)) {
                String id = decode(rest.substring("/nodes/".length()));
                Object data = service.nodeDetail(id);
                if (data == null) sendJson(ex, 404, err("node_not_found"));
                else sendJson(ex, 200, new ApiResponse<>(data));
                return;
            }
            if (rest.equals("/components") && "GET".equals(method)) {
                sendJson(ex, 200, new ApiResponse<>(service.components(query.get("kind"), query.get("service"))));
                return;
            }
            if (rest.equals("/search") && "GET".equals(method)) {
                sendJson(ex, 200, new ApiResponse<>(service.search(query.get("q"))));
                return;
            }
            if (rest.equals("/context") && "GET".equals(method)) {
                List<String> ids = AtlasService.parseCsvList(query.get("ids"));
                sendJson(ex, 200, new ApiResponse<>(service.context(ids)));
                return;
            }
            if (rest.equals("/changes") && "GET".equals(method)) {
                sendJson(ex, 200, new ApiResponse<>(service.changesView()));
                return;
            }
            if (rest.startsWith("/history/") && "GET".equals(method)) {
                Object data = service.history(decode(rest.substring("/history/".length())));
                if (data == null) sendJson(ex, 404, err("node_not_found"));
                else sendJson(ex, 200, new ApiResponse<>(data));
                return;
            }
            if (rest.startsWith("/impact/") && "GET".equals(method)) {
                int depth = parseInt(query.get("depth"), 3);
                Object data = service.impact(decode(rest.substring("/impact/".length())), depth);
                if (data == null) sendJson(ex, 404, err("node_not_found"));
                else sendJson(ex, 200, new ApiResponse<>(data));
                return;
            }
            if (rest.startsWith("/related/") && "GET".equals(method)) {
                Object data = service.related(decode(rest.substring("/related/".length())));
                if (data == null) sendJson(ex, 404, err("node_not_found"));
                else sendJson(ex, 200, new ApiResponse<>(data));
                return;
            }
            if (rest.equals("/virtual") && "GET".equals(method)) {
                sendJson(ex, 200, new ApiResponse<>(service.virtualRefs()));
                return;
            }
            if (rest.equals("/cards") && "GET".equals(method)) {
                sendJson(ex, 200, new ApiResponse<>(service.cardsList()));
                return;
            }
            if (rest.equals("/card") && "GET".equals(method)) {
                Object data = service.card(query.get("file"));
                if (data == null) sendJson(ex, 404, err("card_not_found"));
                else sendJson(ex, 200, new ApiResponse<>(data));
                return;
            }
            if (rest.equals("/view-model") && "GET".equals(method)) {
                java.nio.file.Path vm = service.root() == null ? null : service.root().resolve(".atlas").resolve("flow").resolve("view-model.json");
                if (vm == null || !java.nio.file.Files.isRegularFile(vm)) {
                    sendJson(ex, 404, err("view_model_not_found"));
                } else {
                    send(ex, 200, "application/json; charset=utf-8", java.nio.file.Files.readAllBytes(vm));
                }
                return;
            }
            if (rest.equals("/rescan") && "POST".equals(method)) {
                if (rescanHandler == null) {
                    sendJson(ex, 501, err("rescan_not_configured"));
                } else {
                    Object data = rescanHandler.rescan();
                    sendJson(ex, 200, new ApiResponse<>(data));
                }
                return;
            }
            sendJson(ex, 404, err("not_found"));
        } catch (Exception e) {
            Map<String, Object> m = err("internal_error: " + e.getMessage());
            sendJson(ex, 500, m);
        }
    }

    private Map<String, Object> err(String msg) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("v", "0");
        m.put("error", msg);
        return m;
    }

    private void sendJson(HttpExchange ex, int status, Object obj) throws IOException {
        byte[] bytes = mapper.writeValueAsBytes(obj);
        send(ex, status, "application/json; charset=utf-8", bytes);
    }

    private void send(HttpExchange ex, int status, String contentType, byte[] bytes) throws IOException {
        ex.getResponseHeaders().set("Content-Type", contentType);
        ex.getResponseHeaders().set("Access-Control-Allow-Origin", "*");
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = ex.getResponseBody()) {
            os.write(bytes);
        }
    }

    private Map<String, String> parseQuery(String q) {
        Map<String, String> map = new LinkedHashMap<>();
        if (q == null || q.isBlank()) return map;
        for (String pair : q.split("&")) {
            int i = pair.indexOf('=');
            if (i < 0) map.put(decode(pair), "");
            else map.put(decode(pair.substring(0, i)), decode(pair.substring(i + 1)));
        }
        return map;
    }

    private String decode(String s) {
        try {
            return URLDecoder.decode(s, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return s;
        }
    }

    private boolean serveStatic(HttpExchange ex, String path) throws IOException {
        String res;
        String ct;
        switch (path) {
            case "/", "/index.html" -> {
                res = "/web/index.html";
                ct = "text/html; charset=utf-8";
            }
            case "/style.css" -> {
                res = "/web/style.css";
                ct = "text/css; charset=utf-8";
            }
            case "/app.js" -> {
                res = "/web/app.js";
                ct = "text/javascript; charset=utf-8";
            }
            case "/sample-view-model.json" -> {
                res = "/web/sample-view-model.json";
                ct = "application/json; charset=utf-8";
            }
            default -> {
                return false;
            }
        }
        try (var in = HttpApiServer.class.getResourceAsStream(res)) {
            if (in == null) return false;
            send(ex, 200, ct, in.readAllBytes());
            return true;
        }
    }

    private static int parseInt(String s, int dflt) {
        try {
            return Integer.parseInt(s);
        } catch (Exception e) {
            return dflt;
        }
    }
}
