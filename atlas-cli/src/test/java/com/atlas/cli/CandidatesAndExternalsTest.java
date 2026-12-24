package com.atlas.cli;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * 阶段 2 夹具：候选聚类与外部依赖的抽象表示。
 *
 * - 没被认领的形状（store.Find、hub.On）按形状归并成候选，写进 unresolved；
 * - 模块外的包级调用（sdk.Send）变成外部实体，不参与业务流展示；
 * - 出站 HTTP（resty 链、URL 字面量）变成 external_service 组件，不被当成路由。
 */
class CandidatesAndExternalsTest {

    private static void write(Path root, String rel, String content) throws Exception {
        Path p = root.resolve(rel);
        Files.createDirectories(p.getParent());
        Files.writeString(p, content, StandardCharsets.UTF_8);
    }

    private static List<JsonNode> runAdapter(Path project) throws Exception {
        Path repo = Path.of("..").toAbsolutePath().normalize();
        Path adapter = repo.resolve("atlas-adapters/go/atlas-go.mjs");
        assumeTrue(Files.isRegularFile(adapter), "go adapter exists");
        assumeTrue(Files.isDirectory(repo.resolve("atlas-adapters/go/node_modules")), "go adapter deps installed");
        ProcessBuilder pb = new ProcessBuilder("node", adapter.toString());
        pb.directory(project.toFile());
        pb.environment().put("ATLAS_PROJECT", project.toString());
        pb.redirectError(ProcessBuilder.Redirect.INHERIT);
        Process p = pb.start();
        List<JsonNode> rows = new ArrayList<>();
        ObjectMapper om = new ObjectMapper();
        try (var br = new java.io.BufferedReader(new java.io.InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                line = line.trim();
                if (line.isEmpty()) continue;
                rows.add(om.readTree(line));
            }
        }
        assertEquals(0, p.waitFor(), "go adapter exits 0");
        return rows;
    }

    private static List<JsonNode> ofType(List<JsonNode> rows, String type) {
        List<JsonNode> out = new ArrayList<>();
        for (JsonNode r : rows) if (type.equals(r.path("type").asText())) out.add(r.path("data"));
        return out;
    }

    private static JsonNode component(List<JsonNode> rows, String kind, String name) {
        for (JsonNode c : ofType(rows, "component")) {
            if (kind.equals(c.path("kind").asText()) && name.equals(c.path("name").asText())) return c;
        }
        return null;
    }

    private static JsonNode candidate(List<JsonNode> rows, String key) {
        for (JsonNode u : ofType(rows, "unresolved")) {
            if ("candidate".equals(u.path("kind").asText()) && key.equals(u.path("expression").asText())) return u;
        }
        return null;
    }

    @Test
    void candidatesAndExternalRepresentation(@TempDir Path tmp) throws Exception {
        write(tmp, "go.mod", "module example.com/demo\n\ngo 1.19\n");
        write(tmp, "services/svc.go", """
                package services

                import (
                	"context"
                	"net/http"

                	"github.com/go-resty/resty/v2"
                	sdk "github.com/acme/sdk"

                	"example.com/demo/models/dao"
                )

                type Client struct{ restyClient *resty.Client }

                type Hub interface{ On(string, func()) }

                func Query() {
                	var list []*dao.RbRobot
                	q := store.Where("id = ?", 1)
                	q.Find(&list)
                	sdk.Send("payload")
                }

                func CallRemote(c *Client, ctx context.Context, body []byte) {
                	c.restyClient.R().SetContext(ctx).SetBody(body).Post("/api/v1/orders")
                	http.Post("https://hooks.example.com/notify", "application/json", nil)
                }

                func Register(hub Hub) {
                	hub.On("event", Query)
                }
                """);
        write(tmp, "models/dao/dao.go", """
                package dao

                type RbRobot struct{ Id int64 }

                func (t *RbRobot) TableName() string { return "rb_robot" }
                """);

        List<JsonNode> rows = runAdapter(tmp);

        // 候选聚类：按形状归并，带数量和样本
        JsonNode dataAccess = candidate(rows, "data_access|Find");
        assertNotNull(dataAccess, "unclaimed data access shape");
        assertEquals("data_access", dataAccess.path("shape").asText());
        assertEquals(1, dataAccess.path("count").asInt());
        assertTrue(dataAccess.path("samples").get(0).path("expression").asText().contains("q.Find(&list)"));
        JsonNode registration = candidate(rows, "registration|On");
        assertNotNull(registration, "unclaimed registration shape");
        assertEquals(1, registration.path("count").asInt());

        // 外部库：外部实体 + 调用边
        String extId = "go:ext:github.com/acme/sdk.Send";
        JsonNode ext = null;
        for (JsonNode e : ofType(rows, "entity")) if (extId.equals(e.path("id").asText())) ext = e;
        assertNotNull(ext, "external entity");
        assertEquals("external", ext.path("kind").asText());
        assertEquals("external_library", ext.path("role").asText());
        boolean extEdge = false;
        for (JsonNode e : ofType(rows, "edge")) {
            if (extId.equals(e.path("to").asText()) && e.path("from").asText().endsWith("#Query")) extEdge = true;
        }
        assertTrue(extEdge, "call edge to external entity");

        // 出站 HTTP：external_service，不是路由
        JsonNode resty = component(rows, "external_service", "POST /api/v1/orders");
        assertNotNull(resty, "resty call is an external service");
        assertFalse(resty.path("attributes").path("hostResolved").asBoolean());
        assertTrue(resty.path("implRefs").get(0).asText().endsWith("#CallRemote"));
        JsonNode hook = component(rows, "external_service", "hooks.example.com");
        assertNotNull(hook, "url literal is an external service");
        assertTrue(hook.path("attributes").path("hostResolved").asBoolean());
        for (JsonNode c : ofType(rows, "component")) {
            if ("http_endpoint".equals(c.path("kind").asText())) {
                assertFalse(c.path("name").asText().contains("/api/v1/orders"), "outbound call is not a route");
                assertFalse(c.path("name").asText().contains("hooks.example.com"), "outbound call is not a route");
            }
        }
    }
}
