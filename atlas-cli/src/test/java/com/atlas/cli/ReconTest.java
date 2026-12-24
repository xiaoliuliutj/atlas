package com.atlas.cli;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * 侦察（阶段 3）端到端夹具：调用点按"被调符号 + 参数形状"聚类，写入 .atlas/recon.json。
 *
 * - 同一符号不同参数形状是不同聚类；数量按 file:line 去重；每类最多 3 个样本；
 * - 接收者类型解析不出来的调用点归到 ?.字段；
 * - 候选和未解决项来自同一次适配器运行；scan 的输出里没有 recon 行。
 */
class ReconTest {

    private static void write(Path root, String rel, String content) throws Exception {
        Path p = root.resolve(rel);
        Files.createDirectories(p.getParent());
        Files.writeString(p, content, StandardCharsets.UTF_8);
    }

    private static String adapterPath() {
        return Path.of("..").toAbsolutePath().normalize().resolve("atlas-adapters/go/atlas-go.mjs").toString();
    }

    private static List<JsonNode> runAdapter(Path project, boolean recon) throws Exception {
        Path repo = Path.of("..").toAbsolutePath().normalize();
        Path adapter = repo.resolve("atlas-adapters/go/atlas-go.mjs");
        assumeTrue(Files.isRegularFile(adapter), "go adapter exists");
        assumeTrue(Files.isDirectory(repo.resolve("atlas-adapters/go/node_modules")), "go adapter deps installed");
        ProcessBuilder pb = new ProcessBuilder("node", adapter.toString());
        pb.directory(project.toFile());
        pb.environment().put("ATLAS_PROJECT", project.toString());
        if (recon) pb.environment().put("ATLAS_RECON", "1");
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

    private static void config(Path tmp, String command) throws Exception {
        write(tmp, ".atlas/config.yaml", "version: 0\nadapters:\n  external: [\"%s\"]\n".formatted(command));
    }

    private static JsonNode cluster(JsonNode doc, String key) {
        for (JsonNode c : doc.path("clusters")) {
            if (key.equals(c.path("key").asText())) return c;
        }
        return null;
    }

    private static boolean hasCandidate(JsonNode doc, String key) {
        for (JsonNode c : doc.path("candidates")) {
            if (key.equals(c.path("expression").asText())) return true;
        }
        return false;
    }

    @Test
    void reconClustersCallSitesBySymbolAndArgShape(@TempDir Path tmp) throws Exception {
        write(tmp, "go.mod", "module example.com/demo\n\ngo 1.19\n");
        write(tmp, "services/svc.go", """
                package services

                import (
                	"github.com/go-xorm/xorm"

                	"git.100tal.com/tal_udc_go/dbdao"

                	"example.com/demo/models/dao"
                )

                type Hub interface{ On(string, func()) }

                func Query() {
                	var db *xorm.Engine
                	var list []*dao.RbRobot
                	db.Table(dao.RbRobot{}).Where("id = ?", 1).Find(&list)
                	db.Where("name = ?").Find(&list)
                }

                func QueryAgain() {
                	var db *xorm.Engine
                	var list []*dao.RbRobot
                	db.Table(dao.RbRobot{}).Find(&list)
                	db.Exec("delete from rb_robot"); db.Exec("delete from rb_log")
                }

                func ViaFacade() {
                	var list []*dao.RbRobot
                	dbdao.GetDbInstance().Table(dao.RbRobot{}).Find(&list)
                }

                func ViaSession() {
                	var db *xorm.Engine
                	var list []*dao.RbRobot
                	s := db.NewSession()
                	s.Table(dao.RbRobot{}).Find(&list)
                }

                func ViaProjectFacade() {
                	dao.DbUse()
                }

                func ViaProjectType() {
                	var c *dao.Cache
                	c.Lookup("k")
                }

                func Unclaimed(hub Hub) {
                	var db *xorm.Engine
                	var list []*dao.RbRobot
                	q := store.Where("id = ?", 1)
                	q.Find(&list)
                	hub.On("event", Query)
                	db.Table(dao.RbTable).Find(&list)
                }
                """);
        write(tmp, "models/dao/dao.go", """
                package dao

                import "github.com/go-xorm/xorm"

                type RbRobot struct{ Id int64 }

                func (t *RbRobot) TableName() string { return "rb_robot" }

                func DbUse() *xorm.Engine { return nil }

                type Cache struct{}

                func (c *Cache) Lookup(key string) string { return "" }
                """);
        write(tmp, ".atlas/conventions.yaml", """
                version: 1
                project: demo
                generatedBy: test
                layers:
                  - {path: services, layer: APPLICATION}
                  - {path: models, layer: INFRASTRUCTURE}
                dataAccess:
                  - id: xorm
                    receiverTypes: ["*xorm.Engine", "*xorm.Session"]
                    read: [Get, Find, Count]
                    write: [Insert, Update, Delete, Exec]
                    chain: [Table, Where, And, Or, In, ID, Limit, Order, Join, SQL]
                    tableFrom:
                      - {method: Table, arg: 0}
                """);
        write(tmp, ".atlas/config.yaml", """
                version: 0
                adapters:
                  external: ["node %s"]
                """.formatted(adapterPath()));

        AtlasRecon recon = new AtlasRecon();
        AtlasRecon.Result r = recon.run(tmp);

        assertEquals(tmp.resolve(".atlas/recon.json"), r.file);
        JsonNode doc = new ObjectMapper().readTree(r.file.toFile());
        assertEquals(r.clusters, doc.path("clusters").size());
        assertEquals(r.candidates, doc.path("candidates").size());
        assertEquals(r.unresolved, doc.path("unresolved").size());

        // 同一符号、同一形状：5 处调用点（Query 2 行、QueryAgain 1 行、Unclaimed 1 行、ViaSession 1 行），样本最多 3 个
        JsonNode find = cluster(doc, "github.com/go-xorm/xorm.Engine.Find(&ident)");
        assertNotNull(find, "xorm Find cluster: " + doc.path("clusters"));
        assertEquals("method", find.path("kind").asText());
        assertEquals("Find", find.path("field").asText());
        assertEquals("Engine", find.path("receiver").path("typeName").asText());
        assertEquals("github.com/go-xorm/xorm", find.path("receiver").path("importSource").asText());
        assertEquals("&ident", find.path("argShape").asText());
        assertEquals(5, find.path("count").asInt());
        assertEquals(3, find.path("samples").size());
        for (JsonNode s : find.path("samples")) {
            assertEquals("services/svc.go", s.path("file").asText());
            assertTrue(s.path("line").asInt() > 0);
            assertTrue(s.path("expression").asText().contains("Find(&list)"), "sample expression: " + s);
        }

        // 同一符号、不同参数形状 → 不同聚类
        assertEquals(1, cluster(doc, "github.com/go-xorm/xorm.Engine.Where(string,other)").path("count").asInt());
        assertEquals(1, cluster(doc, "github.com/go-xorm/xorm.Engine.Where(string)").path("count").asInt());
        assertEquals(3, cluster(doc, "github.com/go-xorm/xorm.Engine.Table(lit)").path("count").asInt());

        // 链式变量传播：s := db.NewSession() 之后的 s.Table(...).Find(...) 接收者仍是 *xorm.Engine
        assertEquals(1, cluster(doc, "github.com/go-xorm/xorm.Engine.NewSession()").path("count").asInt());

        // 同一行的两处调用算一个调用点；聚类带着调用点明细（文件 → 行号）
        JsonNode exec = cluster(doc, "github.com/go-xorm/xorm.Engine.Exec(string)");
        assertEquals(1, exec.path("count").asInt());
        assertEquals(1, exec.path("samples").size());
        assertEquals(1, exec.path("lines").path("services/svc.go").size());
        assertEquals(exec.path("samples").get(0).path("line").asInt(), exec.path("lines").path("services/svc.go").get(0).asInt());
        assertEquals(5, find.path("lines").path("services/svc.go").size(), "5 个调用点，样本最多 3 个");

        // 接收者类型解析不出来：?.字段（q.Find 与外部包函数作链根的 dbdao.GetDbInstance().Table(...).Find(...)）
        JsonNode unknown = cluster(doc, "?.Find(&ident)");
        assertNotNull(unknown, "unresolved receiver cluster");
        assertEquals(2, unknown.path("count").asInt());
        assertEquals("", unknown.path("receiver").path("typeName").asText());

        // 被调方法能否解析到项目实体：项目类型上的方法能，外部类型、接收者未知、包级调用不能
        assertTrue(cluster(doc, "example.com/demo/models/dao.Cache.Lookup(string)").path("calleeResolved").asBoolean());
        assertFalse(find.path("calleeResolved").asBoolean());
        assertFalse(unknown.path("calleeResolved").asBoolean());
        assertFalse(cluster(doc, "git.100tal.com/tal_udc_go/dbdao.GetDbInstance()").path("calleeResolved").asBoolean());

        // 包级函数调用：外部包的函数看不到源码，接收者类型为空；项目内函数按声明的返回类型给出
        JsonNode facade = cluster(doc, "git.100tal.com/tal_udc_go/dbdao.GetDbInstance()");
        assertNotNull(facade, "package call cluster");
        assertEquals("package", facade.path("kind").asText());
        assertEquals(1, facade.path("count").asInt());
        assertEquals("", facade.path("receiver").path("typeName").asText());
        JsonNode projectFacade = cluster(doc, "example.com/demo/models/dao.DbUse()");
        assertNotNull(projectFacade, "project package call cluster: " + doc.path("clusters"));
        assertEquals("package", projectFacade.path("kind").asText());
        assertEquals("Engine", projectFacade.path("receiver").path("typeName").asText());
        assertEquals("github.com/go-xorm/xorm", projectFacade.path("receiver").path("importSource").asText());

        // 候选与未解决项来自同一次运行；候选单独成栏，不重复出现在未解决项里
        assertTrue(hasCandidate(doc, "data_access|Find"), "data access candidate: " + doc.path("candidates"));
        assertTrue(hasCandidate(doc, "data_access|Find+Table"), "unclaimed chain rooted at a facade call");
        assertTrue(hasCandidate(doc, "registration|On"), "registration candidate");
        assertEquals(3, r.candidates);
        assertEquals(1, r.unresolved);
        assertEquals("table_name", doc.path("unresolved").get(0).path("kind").asText());
        assertEquals("dao.RbTable", doc.path("unresolved").get(0).path("expression").asText());
        for (JsonNode u : doc.path("unresolved")) {
            assertFalse("candidate".equals(u.path("kind").asText()), "candidate not repeated in unresolved");
        }

        // 聚类按数量从大到小
        int prev = Integer.MAX_VALUE;
        for (JsonNode c : doc.path("clusters")) {
            assertTrue(c.path("count").asInt() <= prev, "clusters sorted by count desc");
            prev = c.path("count").asInt();
        }
        int points = 0;
        for (JsonNode c : doc.path("clusters")) points += c.path("count").asInt();
        assertEquals(points, r.callPoints);

        // scan 的输出里没有 recon 行
        for (JsonNode row : runAdapter(tmp, false)) {
            assertFalse("recon".equals(row.path("type").asText()), "scan output has no recon rows");
        }
        assertFalse(runAdapter(tmp, true).isEmpty());
    }

    @Test
    void reconFailsLoudlyAndWritesNothing(@TempDir Path tmp) throws Exception {
        write(tmp, "go.mod", "module example.com/demo\n\ngo 1.19\n");
        Path recon = tmp.resolve(".atlas/recon.json");

        // 没有配置外部适配器
        write(tmp, ".atlas/config.yaml", "version: 0\n");
        IOException none = assertThrows(IOException.class, () -> new AtlasRecon().run(tmp));
        assertTrue(none.getMessage().contains("adapters.external"), none.getMessage());
        assertFalse(Files.exists(recon));

        // 退出码非 0
        write(tmp, "fail.sh", "#!/bin/sh\nexit 3\n");
        config(tmp, "/bin/sh " + tmp.resolve("fail.sh"));
        IOException failed = assertThrows(IOException.class, () -> new AtlasRecon().run(tmp));
        assertTrue(failed.getMessage().contains("退出码 3"), failed.getMessage());
        assertFalse(Files.exists(recon));

        // stdout 不是 JSON：报错要指出是哪个适配器、哪一行
        write(tmp, "garbage.sh", "#!/bin/sh\necho 'not json'\n");
        config(tmp, "/bin/sh " + tmp.resolve("garbage.sh"));
        IOException garbage = assertThrows(IOException.class, () -> new AtlasRecon().run(tmp));
        assertTrue(garbage.getMessage().contains("not json"), garbage.getMessage());
        assertTrue(garbage.getMessage().contains("garbage.sh"), garbage.getMessage());
        assertFalse(Files.exists(recon));

        // 命令不存在
        config(tmp, "/nonexistent/atlas-fake-adapter");
        IOException missing = assertThrows(IOException.class, () -> new AtlasRecon().run(tmp));
        assertTrue(missing.getMessage().contains("无法启动"), missing.getMessage());
        assertFalse(Files.exists(recon));
    }
}
