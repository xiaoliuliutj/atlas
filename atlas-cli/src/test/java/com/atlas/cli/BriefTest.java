package com.atlas.cli;

import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Evidence;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.GraphModel;
import com.atlas.spi.model.LayerRole;
import com.atlas.store.AtlasStore;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * brief（阶段 3）：按 git 范围生成变更影响包——受影响的业务流、表、外部系统，每条带文件行号。
 *
 * 夹具是一个临时 git 仓库（三次提交）加一份手写的语言无关模型。
 */
class BriefTest {

    private static void write(Path root, String rel, String content) throws Exception {
        Path p = root.resolve(rel);
        Files.createDirectories(p.getParent());
        Files.writeString(p, content, StandardCharsets.UTF_8);
    }

    private static void git(Path repo, String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of("git", "-C", repo.toString(),
                "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd).redirectErrorStream(true).start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), out);
    }

    private static CodeEntity entity(String id, String name, String layer, String location) {
        CodeEntity e = new CodeEntity();
        e.id = id;
        e.kind = "method";
        e.name = name;
        e.qualifiedName = name;
        e.layer = LayerRole.valueOf(layer);
        e.location = location;
        e.service = "demo";
        e.evidence.add(new Evidence(AtlasStore.fileOfLocation(location), AtlasStore.lineOfLocation(location), "test", ""));
        return e;
    }

    private static Component component(String id, String kind, String name, Map<String, Object> attributes,
                                       List<String> implRefs, String location) {
        Component c = new Component();
        c.id = id;
        c.kind = kind;
        c.framework = "test";
        c.name = name;
        c.service = "demo";
        c.attributes = new LinkedHashMap<>(attributes);
        c.implRefs = new ArrayList<>(implRefs);
        c.location = location;
        c.evidence.add(new Evidence(AtlasStore.fileOfLocation(location), AtlasStore.lineOfLocation(location), "test", name));
        return c;
    }

    private static Flow flow(String id, String name, List<String> entries, List<String> nodes, List<String> collapsed) {
        Flow f = new Flow();
        f.id = id;
        f.name = name;
        f.kind = "http";
        f.trigger = name;
        f.service = "demo";
        f.entryIds.addAll(entries);
        f.businessNodes.addAll(nodes);
        f.collapsedComponents.addAll(collapsed);
        f.nodeIds.addAll(entries);
        f.nodeIds.addAll(nodes);
        f.nodeIds.addAll(collapsed);
        return f;
    }

    private static void repo(Path tmp) throws Exception {
        repo(tmp, tmp);
    }

    /** 三次提交：1) 初始源码；2) 改 services/order.go 第 6 行和 README；3) 改 app/handler.go 第 3 行、clients/pay.go 第 4 行，README 改名。
     *  gitRoot 是 git 仓库根，项目在 tmp（tmp 是 gitRoot 本身或它的子目录） */
    private static void repo(Path tmp, Path gitRoot) throws Exception {
        Process probe = new ProcessBuilder("git", "--version").redirectErrorStream(true).start();
        probe.getInputStream().readAllBytes();
        assumeTrue(probe.waitFor() == 0, "git available");

        write(tmp, "app/handler.go", """
                package app

                func (h *OrderHandler) CreateOrder(c *gin.Context) {
                	svc := services.NewOrderService()
                	svc.Create(c)
                }

                func Register(r *gin.Engine) {
                	r.POST("/orders", h.CreateOrder)
                }
                """);
        write(tmp, "services/order.go", """
                package services

                type OrderService struct{}

                func (s *OrderService) Create(c *gin.Context) {
                	db.Table(dao.Order{}).Insert(&order)
                	pay.Pay(order)
                }
                """);
        write(tmp, "services/report.go", """
                package services

                func (s *ReportService) Daily() {
                	render()
                }
                """);
        write(tmp, "clients/pay.go", """
                package clients

                func Pay(order *dao.Order) {
                	resty.Post("https://pay.example.com/pay")
                }
                """);
        write(tmp, "README.md", "# demo\n");
        git(gitRoot, "init", "-q");
        git(gitRoot, "add", "-A");
        git(gitRoot, "commit", "-q", "-m", "init");

        write(tmp, "services/order.go", """
                package services

                type OrderService struct{}

                func (s *OrderService) Create(c *gin.Context) {
                	db.Table(dao.Order{}).Insert(&order) // 改了
                	pay.Pay(order)
                }
                """);
        write(tmp, "README.md", "# demo\n\n更新\n");
        git(gitRoot, "add", "-A");
        git(gitRoot, "commit", "-q", "-m", "order");

        write(tmp, "app/handler.go", """
                package app

                func (h *OrderHandler) CreateOrder(c *gin.Context) { // 改了
                	svc := services.NewOrderService()
                	svc.Create(c)
                }

                func Register(r *gin.Engine) {
                	r.POST("/orders", h.CreateOrder)
                }
                """);
        write(tmp, "clients/pay.go", """
                package clients

                func Pay(order *dao.Order) {
                	resty.Post("https://pay.example.com/pay") // 改了
                }
                """);
        Files.createDirectories(tmp.resolve("docs"));
        git(gitRoot, "mv", gitRoot.relativize(tmp.resolve("README.md")).toString(), gitRoot.relativize(tmp.resolve("docs/README.md")).toString());
        git(gitRoot, "add", "-A");
        git(gitRoot, "commit", "-q", "-m", "pay");

        GraphModel g = new GraphModel();
        g.project = "demo";
        g.entities.add(entity("e:handler", "CreateOrder", "ENTRY", "app/handler.go:3"));
        g.entities.add(entity("e:svc", "Create", "APPLICATION", "services/order.go:5"));
        g.entities.add(entity("e:report", "Daily", "APPLICATION", "services/report.go:3"));
        g.entities.add(entity("e:pay", "Pay", "INFRASTRUCTURE", "clients/pay.go:3"));
        g.components.add(component("c:http", "http_endpoint", "POST /orders",
                Map.of("httpMethod", "POST", "path", "/orders", "handlerEntityId", "e:handler"),
                List.of("e:handler"), "app/handler.go:9"));
        g.components.add(component("c:db", "db", "Create · orders",
                Map.of("tables", List.of("orders"), "operation", "write"),
                List.of("e:svc"), "services/order.go:6"));
        g.components.add(component("c:ext", "external_service", "pay.example.com",
                Map.of("protocol", "http", "direction", "outbound", "target", "pay.example.com", "host", "pay.example.com"),
                List.of("e:pay"), "clients/pay.go:4"));

        AtlasStore store = new AtlasStore(tmp);
        store.init();
        AtlasStore.json().writeValue(tmp.resolve(".atlas/model/graph.json").toFile(), g);
        AtlasStore.json().writeValue(tmp.resolve(".atlas/model/flows.json").toFile(), List.of(
                flow("f-1", "POST /orders", List.of("c:http"), List.of("e:handler", "e:svc"), List.of("c:db", "c:ext")),
                flow("f-2", "GET /reports", List.of(), List.of("e:report"), List.of())));
    }

    private static AtlasBrief.NodeImpact node(AtlasBrief.FlowImpact f, String id) {
        for (AtlasBrief.NodeImpact n : f.nodes) {
            if (id.equals(n.id)) return n;
        }
        return null;
    }

    @Test
    void impactPackListsAffectedFlowsTablesAndExternals(@TempDir Path tmp) throws Exception {
        repo(tmp);
        AtlasBrief brief = new AtlasBrief();

        // 第三次提交：改了入口函数声明行和外部调用行，README 改名
        AtlasBrief.Result last = brief.run(tmp, "HEAD~1..HEAD");
        assertEquals("HEAD~1..HEAD", last.range);
        assertEquals(tmp.resolve(".atlas/ai/packs/impact.json"), last.file);
        assertTrue(Files.isRegularFile(last.file));

        assertEquals(List.of("app/handler.go", "clients/pay.go", "docs/README.md"),
                last.files.stream().map(x -> x.path).toList());
        assertEquals("M", last.files.get(0).status);
        assertEquals(1, last.files.get(0).hunks.size());
        assertArrayEquals(new int[]{3, 3}, last.files.get(0).hunks.get(0));
        assertEquals("R", last.files.get(2).status);
        assertEquals("README.md", last.files.get(2).oldPath);
        assertEquals(0, last.files.get(2).hunks.size(), "pure rename has no hunks");

        // f-1 受影响：入口函数在改动行上，路由注册行没改；f-2（services/report.go）不受影响
        assertEquals(List.of("f-1"), last.flows.stream().map(x -> x.id).toList());
        AtlasBrief.FlowImpact f1 = last.flows.get(0);
        assertEquals("POST /orders", f1.name);
        assertEquals(3, f1.nodes.size());
        assertEquals("app/handler.go", node(f1, "e:handler").file);
        assertEquals(3, node(f1, "e:handler").line);
        assertTrue(node(f1, "e:handler").inHunk);
        assertEquals("app/handler.go", node(f1, "c:http").file);
        assertEquals(9, node(f1, "c:http").line);
        assertFalse(node(f1, "c:http").inHunk);
        assertEquals("clients/pay.go", node(f1, "c:ext").file);
        assertEquals(4, node(f1, "c:ext").line);
        assertTrue(node(f1, "c:ext").inHunk);

        assertEquals(0, last.tables.size());
        assertEquals(1, last.externals.size());
        assertEquals("pay.example.com", last.externals.get(0).name);
        assertEquals("clients/pay.go", last.externals.get(0).file);
        assertEquals(4, last.externals.get(0).line);

        JsonNode pack = new ObjectMapper().readTree(last.file.toFile());
        assertEquals("HEAD~1..HEAD", pack.path("range").asText());
        assertEquals(3, pack.path("flows").get(0).path("nodes").size());
        assertEquals("c:http", pack.path("flows").get(0).path("nodes").get(0).path("id").asText(), "入口组件排第一");

        // 第二次 + 第三次提交：服务层文件也改了，流上 5 个节点都受影响，订单表在改动行上
        // （README 在两次提交之间既改了内容又改了名，git 不一定识别成改名，这里只关心有节点的文件）
        AtlasBrief.Result both = brief.run(tmp, "HEAD~2..HEAD");
        AtlasBrief.FileChange order = both.files.stream().filter(x -> "services/order.go".equals(x.path)).findFirst().orElse(null);
        assertNotNull(order, both.files.stream().map(x -> x.path).toList().toString());
        assertEquals(1, order.hunks.size());
        assertArrayEquals(new int[]{6, 6}, order.hunks.get(0));
        assertEquals(List.of("f-1"), both.flows.stream().map(x -> x.id).toList());
        AtlasBrief.FlowImpact all = both.flows.get(0);
        assertEquals(5, all.nodes.size());
        assertEquals("services/order.go", node(all, "e:svc").file);
        assertEquals(5, node(all, "e:svc").line);
        assertFalse(node(all, "e:svc").inHunk, "函数声明行没改，改的是函数体里的第 6 行");
        assertEquals("services/order.go", node(all, "c:db").file);
        assertEquals(6, node(all, "c:db").line);
        assertTrue(node(all, "c:db").inHunk);

        assertEquals(1, both.tables.size());
        assertEquals("orders", both.tables.get(0).table);
        assertEquals("services/order.go", both.tables.get(0).sites.get(0).file);
        assertEquals(6, both.tables.get(0).sites.get(0).line);
        assertTrue(both.tables.get(0).sites.get(0).inHunk);
        assertEquals(1, both.externals.size());

        String text = brief.text(both);
        assertTrue(text.contains("受影响业务流 1 条"), text);
        assertTrue(text.contains("orders"), text);
        assertTrue(text.contains("pay.example.com"), text);
        assertTrue(text.contains("表只统计访问调用点落在变更文件里的表"), text);
    }

    @Test
    void briefReadsHunksUnderGitConfigs(@TempDir Path tmp) throws Exception {
        repo(tmp);
        git(tmp, "config", "diff.mnemonicPrefix", "true");
        git(tmp, "config", "color.ui", "always");
        // 工作区里改了入口函数声明行；单个 rev 的范围按 git 语义是"自该 rev 以来"
        write(tmp, "app/handler.go", """
                package app

                func (h *OrderHandler) CreateOrder(c *gin.Context) { // 工作区里改了
                	svc := services.NewOrderService()
                	svc.Create(c)
                }

                func Register(r *gin.Engine) {
                	r.POST("/orders", h.CreateOrder)
                }
                """);

        AtlasBrief.Result r = new AtlasBrief().run(tmp, "HEAD");
        assertEquals(List.of("app/handler.go"), r.files.stream().map(x -> x.path).toList());
        assertEquals(1, r.files.get(0).hunks.size());
        assertArrayEquals(new int[]{3, 3}, r.files.get(0).hunks.get(0));
        assertEquals(List.of("f-1"), r.flows.stream().map(x -> x.id).toList());
        assertTrue(node(r.flows.get(0), "e:handler").inHunk);
        assertFalse(node(r.flows.get(0), "c:http").inHunk);
    }

    @Test
    void briefWorksWhenProjectIsASubdirectoryOfTheRepo(@TempDir Path outer) throws Exception {
        Path proj = Files.createDirectories(outer.resolve("proj"));
        repo(proj, outer);

        AtlasBrief.Result r = new AtlasBrief().run(proj, "HEAD~1..HEAD");
        assertEquals(List.of("app/handler.go", "clients/pay.go", "docs/README.md"),
                r.files.stream().map(x -> x.path).toList());
        assertEquals(List.of("f-1"), r.flows.stream().map(x -> x.id).toList());
        assertTrue(node(r.flows.get(0), "e:handler").inHunk);
        assertEquals("pay.example.com", r.externals.get(0).name);
    }

    @Test
    void invalidRangeOrNonRepoFails(@TempDir Path tmp) throws Exception {
        repo(tmp);
        AtlasBrief brief = new AtlasBrief();
        assertThrows(IOException.class, () -> brief.run(tmp, "--stat"));
        assertThrows(IOException.class, () -> brief.run(tmp, "  "));
        assertThrows(IOException.class, () -> brief.run(tmp, "no-such-ref..HEAD"));

        Path plain = Files.createDirectory(tmp.resolve("plain"));
        assertThrows(IOException.class, () -> brief.run(plain, "HEAD~1..HEAD"));
    }
}
