package com.atlas.cli;

import com.atlas.ai.AiAnnotationApplier;
import com.atlas.ai.AiAnnotator;
import com.atlas.core.FlowDeriver;
import com.atlas.spi.ProjectContext;
import com.atlas.spi.config.AtlasConfig;
import com.atlas.spi.model.AiAnnotations;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Evidence;
import com.atlas.spi.model.FactBatch;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.FrameworkResult;
import com.atlas.spi.model.GraphModel;
import com.atlas.spi.model.LayerRole;
import com.atlas.spi.model.RawEdge;
import com.atlas.store.AtlasStore;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * 分层架构 Demo 验证：
 * 1) 核心推导层语言无关：是否参与业务流由契约字段 flowRole 决定，不认识 method/function 等语言概念；
 * 2) AI 语义层标注（包级/实体级 layer、flowRole、额外组件/资源/入口）可合并进契约并被核心层消费；
 * 3) AI 标注文件可由 annotate（file provider）产出并做 schema 校验；
 * 4) 端到端夹具 sample-messy-go：非标准命名下，无标注只有入口，AI 标注后识别出业务流/存储/消息/定时任务。
 */
class LayeredArchTest {

    private static CodeEntity ent(String id, String kind, String loc, String flowRole, LayerRole layer) {
        CodeEntity e = new CodeEntity();
        e.id = id;
        e.kind = kind;
        e.name = id.substring(id.lastIndexOf('#') + 1);
        e.qualifiedName = id;
        e.location = loc;
        e.flowRole = flowRole;
        e.layer = layer;
        e.lang = "xlang";
        return e;
    }

    private static RawEdge call(String from, String to) {
        return new RawEdge(from, to, "calls", 0.8);
    }

    @Test
    void coreFlowUsesContractFlowRoleNotLanguageKind() {
        FactBatch facts = new FactBatch();
        // 故意用非 Java/Go 的 kind 名称，证明核心层不按语言 kind 判断
        facts.entities.add(ent("e:handler", "procedure", "svc/entry.x:1", "callable", LayerRole.ENTRY));
        facts.entities.add(ent("e:svc", "procedure", "svc/app.x:10", "callable", LayerRole.APPLICATION));
        facts.entities.add(ent("e:getterLike", "method", "svc/app.x:20", "trivial", LayerRole.APPLICATION));
        facts.entities.add(ent("e:typeEntity", "method", "svc/app.x:30", "type", LayerRole.APPLICATION));
        facts.edges.add(call("e:handler", "e:svc"));
        facts.edges.add(call("e:handler", "e:getterLike"));
        facts.edges.add(call("e:handler", "e:typeEntity"));

        Component ep = new Component();
        ep.id = "c-http";
        ep.kind = "http_endpoint";
        ep.name = "GET /x";
        ep.service = "demo";
        ep.attributes.put("httpMethod", "GET");
        ep.attributes.put("path", "/x");
        ep.attributes.put("handlerEntityId", "e:handler");
        ep.implRefs.add("e:handler");
        FrameworkResult fw = new FrameworkResult();
        fw.components.add(ep);
        fw.entryComponentIds.add(ep.id);

        FlowDeriver.DeriveResult dr = new FlowDeriver().derive(new ProjectContext(), facts, fw);
        assertEquals(1, dr.flows.size());
        Flow f = dr.flows.get(0);
        assertTrue(f.businessNodes.contains("e:handler"));
        assertTrue(f.businessNodes.contains("e:svc"), "callable flowRole should be traversed: " + f.businessNodes);
        assertFalse(f.businessNodes.contains("e:getterLike"), "trivial flowRole should be skipped");
        assertFalse(f.businessNodes.contains("e:typeEntity"), "non-callable flowRole should be skipped");
    }

    @Test
    void aiAnnotationsOverrideLayersAndAddComponents() {
        FactBatch facts = new FactBatch();
        facts.entities.add(ent("e:entry", "fn", "legacy/web/x.go:5", "callable", LayerRole.UNCLASSIFIED));
        facts.entities.add(ent("e:core", "fn", "legacy/do/y.go:8", "callable", LayerRole.UNCLASSIFIED));
        facts.entities.add(ent("e:dao", "fn", "legacy/dao/z.go:9", "callable", LayerRole.UNCLASSIFIED));
        facts.entities.add(ent("e:job", "fn", "legacy/night/j.go:3", "callable", LayerRole.UNCLASSIFIED));
        facts.edges.add(call("e:entry", "e:core"));
        facts.edges.add(call("e:entry", "e:dao"));

        AiAnnotations ann = new AiAnnotations();
        AiAnnotations.LayerHint pHint = new AiAnnotations.LayerHint();
        pHint.path = "legacy/do";
        pHint.layer = "APPLICATION";
        pHint.reason = "业务编排";
        ann.packages.add(pHint);
        AiAnnotations.LayerHint eHint = new AiAnnotations.LayerHint();
        eHint.id = "e:dao";
        eHint.layer = "INFRASTRUCTURE";
        eHint.flowRole = "callable";
        eHint.reason = "自定义 DAO";
        ann.entities.add(eHint);
        AiAnnotations.LayerHint jHint = new AiAnnotations.LayerHint();
        jHint.path = "legacy/night";
        jHint.layer = "APPLICATION";
        ann.packages.add(jHint);

        Component db = new Component();
        db.id = "ai-db";
        db.kind = "db";
        db.name = "DAO";
        db.implRefs.add("e:dao");
        db.attributes.put("tables", List.of("t_x"));
        db.attributes.put("operation", "read");
        ann.components.add(db);

        Component cron = new Component();
        cron.id = "ai-cron";
        cron.kind = "scheduler";
        cron.name = "nighly job";
        cron.attributes.put("handlerEntityId", "e:job");
        cron.implRefs.add("e:job");
        ann.components.add(cron);
        ann.entries.add("ai-cron");

        AiAnnotationApplier.apply(facts, ann);
        assertEquals(LayerRole.APPLICATION, facts.entities.get(1).layer);
        assertEquals(LayerRole.INFRASTRUCTURE, facts.entities.get(2).layer);
        assertEquals(LayerRole.APPLICATION, facts.entities.get(3).layer);

        FrameworkResult fw = AiAnnotationApplier.extras(ann);
        Component ep = new Component();
        ep.id = "c-ep";
        ep.kind = "http_endpoint";
        ep.name = "GET /legacy";
        ep.service = "demo";
        ep.attributes.put("httpMethod", "GET");
        ep.attributes.put("path", "/legacy");
        ep.attributes.put("handlerEntityId", "e:entry");
        ep.implRefs.add("e:entry");
        fw.components.add(ep);
        fw.entryComponentIds.add(ep.id);

        FlowDeriver.DeriveResult dr = new FlowDeriver().derive(new ProjectContext(), facts, fw);
        assertEquals(2, dr.flows.size(), "http flow + AI scheduler entry flow");
        Flow http = dr.flows.stream().filter(f -> "http".equals(f.kind)).findFirst().orElseThrow();
        assertTrue(http.businessNodes.contains("e:core"));
        assertTrue(http.collapsedComponents.contains("ai-db"), "AI db component folded: " + http.collapsedComponents);
        Flow sched = dr.flows.stream().filter(f -> "scheduler".equals(f.kind)).findFirst().orElseThrow();
        assertTrue(sched.businessNodes.contains("e:job"));
    }

    @Test
    void annotateFileProviderValidatesAndWrites(@TempDir Path tmp) throws Exception {
        Path project = tmp.resolve("proj");
        Files.createDirectories(project);
        AtlasStore store = new AtlasStore(project);
        store.init();

        GraphModel graph = new GraphModel();
        graph.project = "proj";
        CodeEntity e = ent("e:1", "fn", "a/b.go:1", "callable", LayerRole.UNCLASSIFIED);
        graph.entities.add(e);

        String json = """
                {"version":0,"provider":"file:demo","model":"offline",
                 "packages":[{"path":"a","layer":"APPLICATION","confidence":0.8,"reason":"ok"}],
                 "entities":[{"id":"e:missing","layer":"DOMAIN"},{"id":"e:1","layer":"NOT_A_LAYER"}],
                 "components":[{"id":"c1","kind":"mq","name":"m","implRefs":["e:nope"]}],
                 "entries":["c1","c-missing"]}
                """;
        Path annFile = project.resolve("ai-input.json");
        Files.writeString(annFile, json, StandardCharsets.UTF_8);

        AiAnnotator.Result r = new AiAnnotator().run(project, graph, new AtlasConfig(), "file:" + annFile);
        assertNotNull(r.annotations);
        assertTrue(r.warnings.stream().anyMatch(w -> w.contains("e:missing")), "missing entity warned: " + r.warnings);
        assertTrue(r.warnings.stream().anyMatch(w -> w.contains("NOT_A_LAYER")), "bad layer warned: " + r.warnings);
        assertTrue(r.warnings.stream().anyMatch(w -> w.contains("implRef")), "bad implRef warned: " + r.warnings);
        assertTrue(r.warnings.stream().anyMatch(w -> w.contains("c-missing")), "missing entry warned: " + r.warnings);

        store.writeAiAnnotations(r.annotations);
        AiAnnotations back = store.readAiAnnotations();
        assertNotNull(back);
        assertEquals(1, back.packages.size());
        assertEquals("a", back.packages.get(0).path);
    }

    @Test
    void messyFixtureAiLayerTurnsEntryOnlyIntoBusinessFlows() throws Exception {
        Path repo = Path.of("..").toAbsolutePath().normalize();
        Path fixture = repo.resolve("atlas-demo/sample-messy-go");
        Path adapter = repo.resolve("atlas-adapters/go/atlas-go.mjs");
        assumeTrue(Files.isRegularFile(adapter), "go adapter exists");
        assumeTrue(Files.isDirectory(repo.resolve("atlas-adapters/go/node_modules")), "go adapter deps installed");
        assumeTrue(Files.isDirectory(fixture), "messy fixture exists");

        // 复制到临时目录对比「无 AI 标注」与「有 AI 标注」
        Path work = Files.createTempDirectory("atlas-messy-");
        copyDir(fixture, work);
        // 把外部适配器改为绝对路径，保证在临时目录也能执行
        Path cfg = work.resolve(".atlas/config.yaml");
        String yaml = Files.readString(cfg, StandardCharsets.UTF_8)
                .replace("node ../../atlas-adapters/go/atlas-go.mjs", "node " + adapter.toString().replace('\\', '/'));
        Files.writeString(cfg, yaml, StandardCharsets.UTF_8);

        Path aiDir = work.resolve(".atlas/ai");
        Path aiBak = Files.createTempDirectory("atlas-messy-ai-");
        copyDir(aiDir, aiBak);
        deleteDir(aiDir);

        ScanRunner.ScanSummary base = new ScanRunner().run(work);
        assertEquals(0, base.aiAnnotations);
        assertEquals(1, base.flows, "无 AI 标注：只有入口流");
        assertTrue(base.componentsByKind.getOrDefault("db", 0) == 0);
        assertTrue(base.componentsByKind.getOrDefault("mq", 0) == 0);
        assertTrue(base.componentsByKind.getOrDefault("scheduler", 0) == 0);

        copyDir(aiBak, aiDir);
        ScanRunner.ScanSummary withAi = new ScanRunner().run(work);
        assertEquals(13, withAi.aiAnnotations, "AI 标注条目数");
        assertEquals(2, withAi.flows, "AI 标注后：http 业务流 + 定时任务流");
        assertEquals(1, withAi.componentsByKind.getOrDefault("db", 0));
        assertEquals(1, withAi.componentsByKind.getOrDefault("mq", 0));
        assertEquals(1, withAi.componentsByKind.getOrDefault("scheduler", 0));

        Path flowsFile = work.resolve(".atlas/model/flows.json");
        String flowsJson = Files.readString(flowsFile, StandardCharsets.UTF_8);
        assertTrue(flowsJson.contains("Process"), "AI 包级分层后 core.Process 进入业务节点: " + flowsJson);
        assertTrue(flowsJson.contains("messy-db-dao-load"));
        assertTrue(flowsJson.contains("messy-mq-emit"));
    }

    @Test
    void aiPatchesModifyExistingComponentsAndPromoteEntry() {
        Component ep = new Component();
        ep.id = "go-http-1";
        ep.kind = "http_endpoint";
        ep.name = "GET ⟨prefix.API⟩/orders";
        ep.location = "router/router.go:10";
        ep.attributes.put("path", "⟨prefix.API⟩/orders");
        ep.attributes.put("handlerEntityId", null);
        java.util.List<Component> comps = new java.util.ArrayList<>(List.of(ep));

        AiAnnotations ann = new AiAnnotations();
        AiAnnotations.ComponentPatch patch = new AiAnnotations.ComponentPatch();
        patch.target = "go-http-1";
        patch.attributes.put("path", "/api/v1/orders");
        patch.attributes.put("pathResolved", true);
        patch.implRefs.add("go:func:router/router.go#listOrders");
        patch.attributes.put("handlerEntityId", "go:func:router/router.go#listOrders");
        patch.entry = true;
        patch.reason = "外部 module 常量前缀 API=/api/v1";
        ann.patches.add(patch);
        AiAnnotations.Rule rule = new AiAnnotations.Rule();
        rule.kind = "subscriptionRegistrar";
        rule.symbol = "Broker.Register";
        ann.rules.add(rule);
        assertEquals(2, AiAnnotationApplier.hintCount(ann));

        List<String> entryIds = AiAnnotationApplier.applyComponentPatches(comps, ann);
        assertEquals(List.of("go-http-1"), entryIds);
        assertEquals("/api/v1/orders", ep.attributes.get("path"));
        assertEquals("go:func:router/router.go#listOrders", ep.attributes.get("handlerEntityId"));
        assertTrue(ep.implRefs.contains("go:func:router/router.go#listOrders"));
        assertTrue(ep.evidence.stream().anyMatch(ev -> "ai:patch".equals(ev.rule)));

        // 不存在的目标只告警，不修改
        AiAnnotations.ComponentPatch missing = new AiAnnotations.ComponentPatch();
        missing.target = "no-such-comp";
        ann.patches.add(missing);
        AiAnnotator validator = new AiAnnotator();
        GraphModel g = new GraphModel();
        List<String> warnings = validator.validate(ann, g);
        assertTrue(warnings.stream().anyMatch(w -> w.contains("no-such-comp")), "missing patch target warned: " + warnings);
    }

    private static void copyDir(Path src, Path dst) throws Exception {
        try (Stream<Path> walk = Files.walk(src)) {
            for (Path p : walk.toList()) {
                Path target = dst.resolve(src.relativize(p).toString());
                if (Files.isDirectory(p)) {
                    Files.createDirectories(target);
                } else {
                    Files.createDirectories(target.getParent());
                    Files.copy(p, target, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                }
            }
        }
    }

    private static void deleteDir(Path dir) throws Exception {
        if (!Files.exists(dir)) return;
        try (Stream<Path> walk = Files.walk(dir)) {
            for (Path p : walk.sorted(java.util.Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(p);
            }
        }
    }
}
