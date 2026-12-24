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
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * 约定文件驱动的抽取（阶段 1）端到端夹具：
 * 1) 路由：handler 包装（ctl.Response(ctl.x)）拆包 + 挂载前缀（X.Router(v1.Group("/hot"))）；
 * 2) 数据访问：外部封装返回类型（dbdao.GetDbInstance → *xorm.Engine）+ Table(dao.Model{}) 表名；
 * 3) 消费注册：map[topic]handler 形状；
 * 4) 调度注册：按 registrar 符号识别；
 * 5) 目录先验与符号例外；覆盖度计数。
 */
class ConventionsTest {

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

    private static int hits(JsonNode coverage, String kind, String id) {
        for (JsonNode c : coverage.path("conventions")) {
            if (kind.equals(c.path("kind").asText()) && id.equals(c.path("id").asText())) return c.path("hits").asInt();
        }
        return -1;
    }

    @Test
    void conventionsDriveExtraction(@TempDir Path tmp) throws Exception {
        write(tmp, "go.mod", "module example.com/demo\n\ngo 1.19\n");
        write(tmp, "app/controller/ctl.go", """
                package controller

                import (
                	"github.com/gin-gonic/gin"

                	"example.com/demo/services"
                )

                type BaseApiCtl struct{}

                func (b *BaseApiCtl) Response(h func(*gin.Context)) gin.HandlerFunc { return h }

                type HotCtl struct{ BaseApiCtl }

                func (ctl *HotCtl) Router(router *gin.RouterGroup) {
                	router.POST("/robot/list", ctl.Response(ctl.robotList))
                	router.GET("/detail", ctl.Response(ctl.detail))
                }

                func (ctl *HotCtl) robotList(c *gin.Context) { services.Query() }
                func (ctl *HotCtl) detail(c *gin.Context)     {}
                """);
        write(tmp, "app/router/router.go", """
                package router

                import (
                	"github.com/gin-gonic/gin"

                	"example.com/demo/app/controller"
                )

                func RegisterRouter(router *gin.Engine) {
                	v1 := router.Group("/v1")
                	new(controller.HotCtl).Router(v1.Group("/hot"))
                }
                """);
        write(tmp, "services/svc.go", """
                package services

                import (
                	"git.100tal.com/tal_udc_go/dbdao"

                	"example.com/demo/models/dao"
                )

                func Query() {
                	db := dbdao.GetDbInstance()
                	var list []*dao.RbRobot
                	db.Table(dao.RbRobot{}).Where("id = ?", 1).Find(&list)
                }

                // 链根是包级函数调用：接收者类型来自被调函数的声明返回类型
                func QueryViaBinder() {
                	var list []*dao.RbRobot
                	dao.DbUse().Table(dao.RbRobot{}).Where("id = ?", 1).Find(&list)
                }

                func HandleA(b []byte) {}
                func HandleB(b []byte) {}
                """);
        write(tmp, "models/dao/dao.go", """
                package dao

                import "github.com/go-xorm/xorm"

                type RbRobot struct{ Id int64 }

                func (t *RbRobot) TableName() string { return "rb_robot" }

                func DbUse() *xorm.Engine { return nil }
                """);
        write(tmp, "cmd/consumer/main.go", """
                package main

                import (
                	crontab "github.com/robfig/cron/v3"
                	"git.100tal.com/tal_udc_go/worker"

                	"example.com/demo/services"
                )

                func main() {
                	s := worker.NewWorker()
                	handleFunc := map[string]worker.Handle{
                		"topic_a": services.HandleA,
                		"topic_b": services.HandleB,
                	}
                	s.RegisterHandle(handleFunc)
                	cb := crontab.New()
                	cb.AddFunc("0 * * * *", func() { job.Handel.Run(nil) })
                }
                """);
        write(tmp, ".atlas/conventions.yaml", """
                version: 1
                project: demo
                generatedBy: test
                layers:
                  - {path: app/controller, layer: ENTRY}
                  - {path: services, layer: APPLICATION}
                  - {path: models, layer: INFRASTRUCTURE}
                  - {path: cmd, layer: ENTRY}
                symbolRules:
                  - {symbol: "*.TableName", layer: INFRASTRUCTURE, role: table_model}
                routes:
                  - id: gin-controller
                    handlerWrapper: {method: Response, handlerArg: 0}
                mounts:
                  - {id: ctl-router, method: "*.Router", prefixArg: 0}
                dataAccess:
                  - id: xorm
                    receiverTypes: ["*xorm.Engine", "*xorm.Session"]
                    facade:
                      - {symbol: "git.100tal.com/tal_udc_go/dbdao.GetDbInstance", returns: "*xorm.Engine", returnsImportPath: "github.com/go-xorm/xorm"}
                    read: [Get, Find, Count]
                    write: [Insert, Update, Delete, Exec]
                    chain: [Table, Where, And, Or, In, ID, Limit, Order, Join, SQL]
                    tableFrom:
                      - {method: Table, arg: 0}
                messaging:
                  consumers:
                    - {id: worker, registrar: "git.100tal.com/tal_udc_go/worker.Worker.RegisterHandle", shape: map}
                schedulers:
                  - {id: cron, registrar: "github.com/robfig/cron/v3.AddFunc", scheduleArg: 0, handlerArg: 1}
                entries:
                  - {kind: scheduler, name: Nightly, handler: "services/svc.go#HandleA", schedule: "0 2 * * *"}
                """);

        List<JsonNode> rows = runAdapter(tmp);

        // 路由：挂载前缀 + 包装拆包
        JsonNode list = component(rows, "http_endpoint", "POST /v1/hot/robot/list");
        assertNotNull(list, "mounted route exists");
        assertTrue(list.path("attributes").path("handlerEntityId").asText().endsWith("#HotCtl.robotList"), "wrapper unwrapped to handler");
        assertEquals("ctl-router", list.path("attributes").path("mountedBy").asText());
        assertNotNull(component(rows, "http_endpoint", "GET /v1/hot/detail"), "second mounted route");

        // 数据访问：外部封装 + Table(dao.Model{}) → TableName()
        JsonNode db = component(rows, "db", "Query · rb_robot");
        assertNotNull(db, "db component from facade type");
        assertEquals("rb_robot", db.path("attributes").path("tables").get(0).asText());
        JsonNode viaBinder = component(rows, "db", "QueryViaBinder · rb_robot");
        assertNotNull(viaBinder, "chain rooted at a package function call uses its declared return type");

        // 消费注册：map[topic]handler
        JsonNode a = component(rows, "mq", "consume topic_a");
        assertNotNull(a, "consumer from map registration");
        assertTrue(a.path("attributes").path("handlerEntityId").asText().endsWith("#HandleA"), "map value bound as handler");
        assertTrue(component(rows, "mq", "consume topic_b").path("attributes").path("handlerEntityId").asText().endsWith("#HandleB"));

        // 调度注册
        List<JsonNode> schedulers = new ArrayList<>();
        for (JsonNode c : ofType(rows, "component")) if ("scheduler".equals(c.path("kind").asText())) schedulers.add(c);
        assertEquals(2, schedulers.size(), "registered scheduler + explicit entry");

        // 显式入口
        JsonNode nightly = component(rows, "scheduler", "Nightly");
        assertNotNull(nightly, "explicit entry from conventions");
        assertTrue(nightly.path("attributes").path("handlerEntityId").asText().endsWith("#HandleA"));
        assertEquals("0 2 * * *", nightly.path("attributes").path("schedule").asText());

        // 符号例外
        boolean tableNameRule = false;
        for (JsonNode e : ofType(rows, "entity")) {
            if ("TableName".equals(e.path("name").asText())) {
                tableNameRule = "INFRASTRUCTURE".equals(e.path("layer").asText()) && "table_model".equals(e.path("role").asText());
            }
        }
        assertTrue(tableNameRule, "symbolRules applied");

        // 覆盖度 + 无未解决项
        List<JsonNode> coverage = ofType(rows, "coverage");
        assertEquals(1, coverage.size(), "coverage emitted");
        assertEquals(2, hits(coverage.get(0), "handlerWrapper", "Response"));
        assertEquals(2, hits(coverage.get(0), "mounts", "ctl-router"));
        assertTrue(hits(coverage.get(0), "dataAccess", "xorm") >= 1);
        assertEquals(1, hits(coverage.get(0), "messaging.consumers", "worker"));
        assertEquals(1, hits(coverage.get(0), "schedulers", "cron"));
        assertEquals(0, ofType(rows, "unresolved").size(), "nothing unresolved");
    }
}
