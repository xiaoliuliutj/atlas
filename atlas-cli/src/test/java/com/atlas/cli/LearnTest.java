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
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * learn（阶段 3）：校验 .atlas/conventions.yaml，并给出每条约定在侦察结果里认领的聚类规模，
 * 供分析者填 .atlas/expectations.yaml。
 */
class LearnTest {

    private static void write(Path root, String rel, String content) throws Exception {
        Path p = root.resolve(rel);
        Files.createDirectories(p.getParent());
        Files.writeString(p, content, StandardCharsets.UTF_8);
    }

    private static void project(Path tmp) throws Exception {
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

                func MountUnknown(r interface{}, g *gin.RouterGroup) {
                	r.Router(g)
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

                func QueryViaSession() {
                	db := dbdao.GetDbInstance()
                	var list []*dao.RbRobot
                	s := db.NewSession()
                	s.Table(dao.RbRobot{}).Find(&list)
                	dao.DbUse()
                }

                func HandleA(b []byte) {}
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
                  - {path: app/router, layer: ENTRY}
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
                  - {id: crontab, registrar: "github.com/robfig/cron/v3.AddFunc", scheduleArg: 0, handlerArg: 1}
                """);
        write(tmp, ".atlas/config.yaml", """
                version: 0
                adapters:
                  external: ["node %s"]
                """.formatted(Path.of("..").toAbsolutePath().normalize().resolve("atlas-adapters/go/atlas-go.mjs")));
    }

    /** 单独跑一次适配器（不带 ATLAS_RECON），取它输出的覆盖度行 */
    private static JsonNode coverage(Path project) throws Exception {
        Path adapter = Path.of("..").toAbsolutePath().normalize().resolve("atlas-adapters/go/atlas-go.mjs");
        ProcessBuilder pb = new ProcessBuilder("node", adapter.toString());
        pb.directory(project.toFile());
        pb.environment().put("ATLAS_PROJECT", project.toString());
        pb.redirectError(ProcessBuilder.Redirect.INHERIT);
        Process p = pb.start();
        JsonNode coverage = null;
        ObjectMapper om = new ObjectMapper();
        try (var br = new java.io.BufferedReader(new java.io.InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                line = line.trim();
                if (line.isEmpty()) continue;
                JsonNode row = om.readTree(line);
                if ("coverage".equals(row.path("type").asText())) coverage = row.path("data");
            }
        }
        assertEquals(0, p.waitFor(), "go adapter exits 0");
        assertNotNull(coverage, "go adapter emitted coverage");
        return coverage;
    }

    private static int hits(JsonNode coverage, String kind, String id) {
        for (JsonNode c : coverage.path("conventions")) {
            if (kind.equals(c.path("kind").asText()) && id.equals(c.path("id").asText())) return c.path("hits").asInt();
        }
        return -1;
    }

    private static AtlasLearn.Claim claim(AtlasLearn.Result r, String kind, String id) {
        for (AtlasLearn.Claim c : r.claims) {
            if (kind.equals(c.kind) && id.equals(c.id)) return c;
        }
        return null;
    }

    private static List<String> keys(AtlasLearn.Claim c) {
        List<String> out = new ArrayList<>();
        for (AtlasLearn.ClusterRef k : c.clusters) out.add(k.key);
        return out;
    }

    @Test
    void clusterSizesPerConventionComeFromRecon(@TempDir Path tmp) throws Exception {
        project(tmp);
        new AtlasRecon().run(tmp);

        AtlasLearn learn = new AtlasLearn();
        AtlasLearn.Result r = learn.run(tmp);
        assertTrue(r.conventionsFound);
        assertTrue(r.reconFound);
        assertEquals(List.of(), r.problems);
        assertTrue(r.ok());

        // handler 包装：两处 ctl.Response(ctl.x)；接收者是同包类型，符号不带 import path
        AtlasLearn.Claim wrapper = claim(r, "handlerWrapper", "Response");
        assertNotNull(wrapper, "handlerWrapper claim");
        assertEquals(2, wrapper.callPoints);
        assertEquals(1, wrapper.clusters.size());
        assertEquals("HotCtl.Response(sel)", wrapper.clusters.get(0).key);

        // 挂载：一处 new(controller.HotCtl).Router(v1.Group("/hot"))
        AtlasLearn.Claim mounts = claim(r, "mounts", "ctl-router");
        assertNotNull(mounts, "mounts claim");
        assertEquals(1, mounts.callPoints);
        assertTrue(mounts.clusters.get(0).key.endsWith(".Router(call:Group)"), mounts.clusters.get(0).key);

        // 数据访问：外部封装给出的 *xorm.Engine，含 s := db.NewSession() 之后经变量传播的 s.Table(...).Find(...)，
        // 以及返回 *xorm.Engine 的项目内包级函数 dao.DbUse()；一条链的多个步骤在同一行各进一个聚类，合计时算一个调用点
        AtlasLearn.Claim xorm = claim(r, "dataAccess", "xorm");
        assertNotNull(xorm, "dataAccess claim");
        assertEquals(4, xorm.callPoints);
        assertEquals(5, xorm.clusters.size());
        // 聚类按数量从大到小、同数量按键的字典序
        assertEquals(List.of(
                "github.com/go-xorm/xorm.Engine.Find(&ident)",
                "github.com/go-xorm/xorm.Engine.Table(lit)",
                "example.com/demo/models/dao.DbUse()",
                "github.com/go-xorm/xorm.Engine.NewSession()",
                "github.com/go-xorm/xorm.Engine.Where(string,other)"), keys(xorm));

        // 消费注册：按 registrar 符号
        AtlasLearn.Claim worker = claim(r, "messaging.consumers", "worker");
        assertNotNull(worker, "consumer claim");
        assertEquals(1, worker.callPoints);
        assertEquals("git.100tal.com/tal_udc_go/worker.Worker.RegisterHandle(ident)", worker.clusters.get(0).key);

        // 调度注册：按 registrar 符号；cb 来自外部包的 New()，类型名解析不出来，符号里是 import path + ?
        AtlasLearn.Claim cron = claim(r, "schedulers", "crontab");
        assertNotNull(cron, "scheduler claim");
        assertEquals(1, cron.callPoints);
        assertEquals("github.com/robfig/cron/v3.?.AddFunc(string,func)", cron.clusters.get(0).key);

        // learn 的合计与适配器覆盖度同口径：包装、数据访问、消费注册、调度注册四项相等；
        // mounts 是挂载调用点，覆盖度按挂载到的路由行计，输出里要写明
        JsonNode coverage = coverage(tmp);
        for (String[] pair : List.of(
                new String[]{"handlerWrapper", "Response"},
                new String[]{"dataAccess", "xorm"},
                new String[]{"messaging.consumers", "worker"},
                new String[]{"schedulers", "crontab"})) {
            assertEquals(hits(coverage, pair[0], pair[1]), claim(r, pair[0], pair[1]).callPoints, pair[0] + ":" + pair[1]);
        }
        assertNotEquals(hits(coverage, "mounts", "ctl-router"), mounts.callPoints);
        assertTrue(learn.text(r).contains("mounts:ctl-router  1 处挂载调用点"), learn.text(r));
        assertTrue(learn.text(r).contains("覆盖度按挂载到的路由行计"), learn.text(r));

        String text = learn.text(r);
        assertTrue(text.contains("dataAccess:xorm  4 处调用点"), text);
        assertTrue(text.contains("github.com/go-xorm/xorm.Engine.Find(&ident)"), text);

        JsonNode json = new ObjectMapper().readTree(learn.json(r));
        assertTrue(json.path("ok").asBoolean());
        assertEquals(4, json.path("claims").get(2).path("callPoints").asInt());
    }

    @Test
    void invalidConventionsAreReported(@TempDir Path tmp) throws Exception {
        write(tmp, ".atlas/conventions.yaml", """
                version: 1
                layers:
                  - {path: services, layer: MIDDLE}
                  - {layer: ENTRY}
                routes:
                  - handlerWrapper: {handlerArg: 0}
                mounts:
                  - {id: ctl-router}
                dataAccess:
                  - {receiverTypes: ["*xorm.Engine"]}
                messaging:
                  consumers:
                    - {id: worker}
                schedulers:
                  - {id: crontab}
                entries:
                  - {kind: scheduler, name: Nightly}
                """);

        AtlasLearn learn = new AtlasLearn();
        AtlasLearn.Result r = learn.run(tmp);
        assertTrue(r.conventionsFound);
        assertFalse(r.reconFound);
        assertFalse(r.ok());
        assertEquals(9, r.problems.size(), r.problems.toString());
        for (String keyword : List.of("layers services", "layers 缺少 path", "routes 缺少 id", "handlerWrapper 缺少 method",
                "mounts ctl-router", "dataAccess 缺少 id", "messaging.consumers worker", "schedulers crontab", "entries Nightly")) {
            assertTrue(r.problems.stream().anyMatch(p -> p.contains(keyword)), keyword + " in " + r.problems);
        }
        assertTrue(learn.text(r).contains("atlas recon"), "text points to recon when there is none");
    }

    @Test
    void reconWithoutCallPointsIsReported(@TempDir Path tmp) throws Exception {
        write(tmp, ".atlas/conventions.yaml", "version: 1\nlayers:\n  - {path: services, layer: APPLICATION}\n");
        write(tmp, ".atlas/recon.json", "{\"clusters\": [{\"key\": \"Engine.Find(&ident)\", \"count\": 3}]}");

        AtlasLearn.Result r = new AtlasLearn().run(tmp);
        assertTrue(r.conventionsFound);
        assertTrue(r.reconFound);
        assertFalse(r.ok());
        assertEquals(1, r.problems.size(), r.problems.toString());
        assertTrue(r.problems.get(0).contains("atlas recon"), r.problems.toString());
    }
}
