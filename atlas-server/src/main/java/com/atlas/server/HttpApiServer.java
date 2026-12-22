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
                if ("GET".equals(method) && ("/".equals(path) || "/index.html".equals(path))) {
                    send(ex, 200, "text/html; charset=utf-8", demoPage().getBytes(StandardCharsets.UTF_8));
                    return;
                }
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

    private String demoPage() {
        return "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>星图 Atlas · Demo</title>"
                + "<style>body{font-family:Consolas,'Microsoft YaHei',monospace;margin:24px;background:#f6f5ef;color:#20251f}"
                + "h1{font-size:18px}pre{background:#fff;border:1px solid #ccc;padding:10px;overflow:auto;max-height:60vh}"
                + "button{padding:4px 10px;margin:2px;cursor:pointer} .row{display:flex;gap:14px} .col{flex:1;min-width:0}"
                + "code{background:#eee;padding:0 4px}</style></head><body>"
                + "<h1>星图 Atlas · Demo 只读看板</h1>"
                + "<div class='row'><div class='col'><h3>总览</h3><pre id='ov'></pre><h3>业务流</h3><div id='flows'></div></div>"
                + "<div class='col'><h3>详情</h3><pre id='detail'></pre></div></div>"
                + "<script>"
                + "const j=async u=>(await fetch(u)).json();"
                + "j('/api/v0/overview').then(r=>ov.textContent=JSON.stringify(r.data,null,2));"
                + "j('/api/v0/flows').then(r=>{flows.innerHTML=r.data.map(f=>`<button onclick=\"show('${f.id}')\">${f.name} <small>${f.kind} · ${f.service}</small></button>`).join('');});"
                + "async function show(id){detail.textContent=JSON.stringify((await j('/api/v0/flows/'+id)).data,null,2);}"
                + "</script></body></html>";
    }
}
