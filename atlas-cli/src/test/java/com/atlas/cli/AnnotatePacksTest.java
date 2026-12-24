package com.atlas.cli;

import com.atlas.spi.model.AiAnnotations;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Evidence;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.GraphModel;
import com.atlas.spi.model.LayerRole;
import com.atlas.store.AtlasStore;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 语义标注（阶段 3）：annotate --emit 生成证据包（业务流、表模型、外部依赖，每条带证据哈希），
 * annotate --apply 校验 .atlas/ai/semantics.json 的证据引用和哈希后入库，哈希变了的标为过期。
 *
 * 夹具是一份手写的语言无关模型（graph.json / flows.json）加对应的源码行。
 */
class AnnotatePacksTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    private static void write(Path root, String rel, String content) throws Exception {
        Path p = root.resolve(rel);
        Files.createDirectories(p.getParent());
        Files.writeString(p, content, StandardCharsets.UTF_8);
    }

    private static CodeEntity entity(String id, String kind, String name, String qualifiedName,
                                     String layer, String role, String location, String doc) {
        CodeEntity e = new CodeEntity();
        e.id = id;
        e.kind = kind;
        e.name = name;
        e.qualifiedName = qualifiedName;
        e.layer = LayerRole.valueOf(layer);
        e.role = role;
        e.location = location;
        e.doc = doc;
        e.lang = "go";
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

    /** 源码 + 模型：一条下单流（入口 → 服务 → 订单表 + 支付网关），一个表模型，一个外部系统 */
    private static void project(Path tmp) throws Exception {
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
        write(tmp, "models/dao/order.go", """
                package dao

                type Order struct {
                	Id int64
                }

                func (t *Order) TableName() string { return "orders" }
                """);
        write(tmp, "clients/pay.go", """
                package clients

                func Pay(order *dao.Order) {
                	resty.Post("https://pay.example.com/pay")
                }
                """);

        GraphModel g = new GraphModel();
        g.project = "demo";
        g.entities.add(entity("e:handler", "method", "CreateOrder", "app.OrderHandler.CreateOrder",
                "ENTRY", "go_method", "app/handler.go:3", "创建订单"));
        g.entities.add(entity("e:svc", "method", "Create", "services.OrderService.Create",
                "APPLICATION", "go_method", "services/order.go:5", null));
        g.entities.add(entity("e:tm", "method", "TableName", "dao.Order.TableName",
                "INFRASTRUCTURE", "table_model", "models/dao/order.go:7", null));
        g.entities.add(entity("e:struct", "struct", "Order", "dao.Order",
                "INFRASTRUCTURE", "go_struct", "models/dao/order.go:3", "订单表模型"));
        g.entities.add(entity("e:pay", "function", "Pay", "clients.Pay",
                "INFRASTRUCTURE", "go_function", "clients/pay.go:3", null));
        g.components.add(component("c:http", "http_endpoint", "POST /orders",
                Map.of("httpMethod", "POST", "path", "/orders", "handlerEntityId", "e:handler"),
                List.of("e:handler"), "app/handler.go:9"));
        g.components.add(component("c:db", "db", "OrderService.Create · orders",
                Map.of("tables", List.of("orders"), "operation", "write"),
                List.of("e:svc"), "services/order.go:6"));
        g.components.add(component("c:ext", "external_service", "pay.example.com",
                Map.of("protocol", "http", "direction", "outbound", "target", "pay.example.com",
                        "host", "pay.example.com", "hostResolved", true),
                List.of("e:pay"), "clients/pay.go:4"));

        Flow f = new Flow();
        f.id = "f-1";
        f.name = "POST /orders";
        f.kind = "http";
        f.trigger = "POST /orders";
        f.service = "demo";
        f.domain = "Order";
        f.readWrite = "write";
        f.entryIds.add("c:http");
        f.businessNodes.add("e:handler");
        f.businessNodes.add("e:svc");
        f.collapsedComponents.add("c:db");
        f.collapsedComponents.add("c:ext");
        f.nodeIds.addAll(List.of("c:http", "e:handler", "e:svc", "c:db", "c:ext"));

        AtlasStore store = new AtlasStore(tmp);
        store.init();
        AtlasStore.json().writeValue(tmp.resolve(".atlas/model/graph.json").toFile(), g);
        AtlasStore.json().writeValue(tmp.resolve(".atlas/model/flows.json").toFile(), List.of(f));
    }

    private static JsonNode pack(Path dir, String file) throws Exception {
        return JSON.readTree(dir.resolve(file).toFile());
    }

    private static Set<String> evidenceIds(JsonNode entry) {
        Set<String> out = new LinkedHashSet<>();
        for (JsonNode e : entry.path("evidence")) out.add(e.path("kind").asText() + " " + e.path("id").asText());
        return out;
    }

    private static ObjectNode item(String kind, String target, String name, String summary, String domain, JsonNode packEntry) {
        ObjectNode o = JSON.createObjectNode();
        o.put("kind", kind);
        o.put("target", target);
        if (name != null) o.put("name", name);
        if (summary != null) o.put("summary", summary);
        if (domain != null) o.put("domain", domain);
        if (packEntry != null) {
            o.set("evidence", packEntry.get("evidence"));
            o.put("evidenceHash", packEntry.path("evidenceHash").asText());
        }
        return o;
    }

    /** 分析者照着证据包写的 semantics.json：证据和证据哈希原样照抄 */
    private static ObjectNode semanticsFromPacks(Path dir) throws Exception {
        ObjectNode root = JSON.createObjectNode();
        ArrayNode arr = root.putArray("semantics");
        JsonNode flow = pack(dir, "flows.json").path("entries").get(0);
        arr.add(item("flow", flow.path("id").asText(), "下单", "创建订单并发起支付", "订单", flow));
        JsonNode object = pack(dir, "entities.json").path("entries").get(0);
        arr.add(item("object", object.path("id").asText(), "订单", null, null, object));
        JsonNode ext = pack(dir, "externals.json").path("entries").get(0);
        arr.add(item("external", ext.path("id").asText(), "支付网关", null, null, ext));
        return root;
    }

    private static AiAnnotations.Semantic semantic(AiAnnotations ann, String kind, String target) {
        for (AiAnnotations.Semantic s : ann.semantics) {
            if (kind.equals(s.kind) && target.equals(s.target)) return s;
        }
        return null;
    }

    @Test
    void emitWritesEvidencePacksWithHashes(@TempDir Path tmp) throws Exception {
        project(tmp);

        AtlasSemantics.EmitResult e = new AtlasSemantics().emit(tmp);
        assertEquals(tmp.resolve(".atlas/ai/packs"), e.dir);
        assertEquals(1, e.flows);
        assertEquals(1, e.objects);
        assertEquals(1, e.externals);

        JsonNode index = pack(e.dir, "index.json");
        assertEquals("demo", index.path("project").asText());
        assertEquals(3, index.path("packs").size());
        assertEquals("flows.json", index.path("packs").get(0).path("file").asText());
        assertEquals(1, index.path("packs").get(0).path("entries").asInt());

        // 业务流：入口、节点、折叠组件；证据是这条流上的全部节点
        JsonNode flow = pack(e.dir, "flows.json").path("entries").get(0);
        assertEquals("f-1", flow.path("id").asText());
        assertEquals("POST /orders", flow.path("trigger").asText());
        assertEquals("Order", flow.path("domain").asText());
        assertEquals("e:handler", flow.path("entry").get(0).path("handlerEntityId").asText());
        assertEquals("app/handler.go:3", flow.path("nodes").get(0).path("location").asText());
        assertEquals("orders", flow.path("components").get(0).path("tables").get(0).asText());
        assertEquals(Set.of("node c:http", "node e:handler", "node e:svc", "node c:db", "node c:ext"), evidenceIds(flow));
        assertEquals(64, flow.path("evidenceHash").asText().length());

        // 表模型：TableName 方法 + 它所属的结构体
        JsonNode object = pack(e.dir, "entities.json").path("entries").get(0);
        assertEquals("e:tm", object.path("id").asText());
        assertEquals("dao.Order.TableName", object.path("name").asText());
        assertEquals("e:struct", object.path("model").path("id").asText());
        assertEquals("models/dao/order.go:3", object.path("model").path("location").asText());
        assertEquals(Set.of("entity e:tm", "entity e:struct"), evidenceIds(object));
        assertEquals(64, object.path("evidenceHash").asText().length());

        // 外部依赖：组件本身；调用方只作上下文
        JsonNode ext = pack(e.dir, "externals.json").path("entries").get(0);
        assertEquals("c:ext", ext.path("id").asText());
        assertEquals("pay.example.com", ext.path("target").asText());
        assertEquals("e:pay", ext.path("callers").get(0).path("id").asText());
        assertEquals(Set.of("node c:ext"), evidenceIds(ext));
        assertEquals(64, ext.path("evidenceHash").asText().length());
    }

    @Test
    void applyStoresSemanticsAndRejectsInvalidEvidence(@TempDir Path tmp) throws Exception {
        project(tmp);
        AtlasSemantics sem = new AtlasSemantics();
        AtlasSemantics.EmitResult e = sem.emit(tmp);
        write(tmp, ".atlas/ai/semantics.json", semanticsFromPacks(e.dir).toString());

        AtlasSemantics.ApplyResult a = sem.apply(tmp);
        assertEquals(3, a.applied);
        assertEquals(0, a.stale);
        assertEquals(0, a.rejected, a.rejections.toString());
        assertEquals(tmp.resolve(".atlas/ai/annotations.json"), a.file);

        AiAnnotations ann = new AtlasStore(tmp).readAiAnnotations();
        assertNotNull(ann);
        assertEquals(3, ann.semantics.size());
        AiAnnotations.Semantic flow = semantic(ann, "flow", "f-1");
        assertEquals("下单", flow.name);
        assertEquals("创建订单并发起支付", flow.summary);
        assertEquals("订单", flow.domain);
        assertFalse(flow.stale);
        assertEquals(5, flow.evidence.size());
        assertEquals("支付网关", semantic(ann, "external", "c:ext").name);
        assertEquals("订单", semantic(ann, "object", "e:tm").name);

        // 证据引用不存在、实体 id 指向组件、行号越界、没有证据、没有哈希、目标不是表模型：都不入库
        ObjectNode bad = JSON.createObjectNode();
        ArrayNode arr = bad.putArray("semantics");
        ObjectNode missingFlow = item("flow", "f-404", "不存在的流", null, null, null);
        missingFlow.putArray("evidence").addObject().put("kind", "node").put("id", "e:handler");
        missingFlow.put("evidenceHash", "x");
        arr.add(missingFlow);
        ObjectNode missingNode = item("flow", "f-1", "节点不存在", null, null, null);
        missingNode.putArray("evidence").addObject().put("kind", "node").put("id", "e:404");
        missingNode.put("evidenceHash", "x");
        arr.add(missingNode);
        ObjectNode notEntity = item("object", "e:tm", "实体 id 指向组件", null, null, null);
        notEntity.putArray("evidence").addObject().put("kind", "entity").put("id", "c:http");
        notEntity.put("evidenceHash", "x");
        arr.add(notEntity);
        ObjectNode badLine = item("flow", "f-1", "行号越界", null, null, null);
        badLine.putArray("evidence").addObject().put("kind", "file").put("file", "services/order.go").put("line", 999);
        badLine.put("evidenceHash", "x");
        arr.add(badLine);
        arr.add(item("external", "c:ext", "没有证据", null, null, null));
        ObjectNode noHash = item("flow", "f-1", "没有哈希", null, null, null);
        noHash.putArray("evidence").addObject().put("kind", "node").put("id", "e:handler");
        arr.add(noHash);
        ObjectNode notTableModel = item("object", "e:struct", "不是表模型", null, null, null);
        notTableModel.putArray("evidence").addObject().put("kind", "entity").put("id", "e:struct");
        notTableModel.put("evidenceHash", "x");
        arr.add(notTableModel);
        write(tmp, ".atlas/ai/semantics.json", bad.toString());

        AtlasSemantics.ApplyResult rejected = sem.apply(tmp);
        assertEquals(0, rejected.applied);
        assertEquals(7, rejected.rejected, rejected.rejections.toString());
        for (String keyword : List.of("f-404", "e:404", "c:http", "999", "没有证据", "evidenceHash", "表模型")) {
            assertTrue(rejected.rejections.stream().anyMatch(x -> x.contains(keyword)), keyword + " in " + rejected.rejections);
        }

        // 被拒绝的条目不覆盖已有标注
        AiAnnotations after = new AtlasStore(tmp).readAiAnnotations();
        assertEquals(3, after.semantics.size());
        assertEquals("下单", semantic(after, "flow", "f-1").name);
    }

    @Test
    void changedEvidenceIsMarkedStale(@TempDir Path tmp) throws Exception {
        project(tmp);
        AtlasSemantics sem = new AtlasSemantics();
        AtlasSemantics.EmitResult e = sem.emit(tmp);
        String flowHashBefore = pack(e.dir, "flows.json").path("entries").get(0).path("evidenceHash").asText();
        write(tmp, ".atlas/ai/semantics.json", semanticsFromPacks(e.dir).toString());
        assertEquals(0, sem.apply(tmp).stale);

        AtlasCheck check = new AtlasCheck();
        AtlasCheck.Result fresh = check.run(tmp);
        assertEquals(3, fresh.annotations);
        assertEquals(0, fresh.staleAnnotations);

        // 服务层的函数声明行变了：流的证据哈希变了，表模型和外部系统不受影响
        write(tmp, "services/order.go", """
                package services

                type OrderService struct{}

                func (s *OrderService) Create(c *gin.Context) { // 改过
                	db.Table(dao.Order{}).Insert(&order)
                	pay.Pay(order)
                }
                """);

        AtlasSemantics.ApplyResult a = sem.apply(tmp);
        assertEquals(3, a.applied);
        assertEquals(1, a.stale);
        assertEquals(0, a.rejected, a.rejections.toString());
        AiAnnotations ann = new AtlasStore(tmp).readAiAnnotations();
        assertTrue(semantic(ann, "flow", "f-1").stale);
        assertFalse(semantic(ann, "object", "e:tm").stale);
        assertFalse(semantic(ann, "external", "c:ext").stale);

        // check 自己重算哈希，不依赖入库时留下的标记
        AtlasCheck.Result stale = check.run(tmp);
        assertEquals(3, stale.annotations);
        assertEquals(1, stale.staleAnnotations);
        assertEquals("f-1", stale.stale.get(0).get("target"));
        assertTrue(check.text(stale).contains("过期标注"), check.text(stale));

        // 重新生成的证据包里，这条流的哈希也变了
        AtlasSemantics.EmitResult again = sem.emit(tmp);
        assertNotEquals(flowHashBefore, pack(again.dir, "flows.json").path("entries").get(0).path("evidenceHash").asText());
    }

    @Test
    void applyRefusesToOverwriteUnreadableAnnotations(@TempDir Path tmp) throws Exception {
        project(tmp);
        AtlasSemantics sem = new AtlasSemantics();
        AtlasSemantics.EmitResult e = sem.emit(tmp);
        write(tmp, ".atlas/ai/semantics.json", semanticsFromPacks(e.dir).toString());
        // 手写的标注里有模型不认识的字段：读不出来，也不能被本次语义覆盖掉
        String unreadable = "{\"packages\": [{\"path\": \"services\", \"layer\": \"APPLICATION\"}], \"note\": \"hand written\"}";
        write(tmp, ".atlas/ai/annotations.json", unreadable);

        IOException ex = assertThrows(IOException.class, () -> sem.apply(tmp));
        assertTrue(ex.getMessage().contains("annotations.json"), ex.getMessage());
        assertEquals(unreadable, Files.readString(tmp.resolve(".atlas/ai/annotations.json")));
    }

    @Test
    void nonUtf8SourceLineStillCountsAsEvidence(@TempDir Path tmp) throws Exception {
        project(tmp);
        Charset gbk = Charset.forName("GBK");
        String src = """
                package services

                type OrderService struct{}

                func (s *OrderService) Create(c *gin.Context) { // 订单创建
                	db.Table(dao.Order{}).Insert(&order)
                	pay.Pay(order)
                }
                """;
        Files.write(tmp.resolve("services/order.go"), src.getBytes(gbk));

        AtlasSemantics sem = new AtlasSemantics();
        AtlasSemantics.EmitResult e = sem.emit(tmp);
        write(tmp, ".atlas/ai/semantics.json", semanticsFromPacks(e.dir).toString());
        assertEquals(0, sem.apply(tmp).stale);

        // 同一行改了字（GBK 编码）：流的证据变了
        Files.write(tmp.resolve("services/order.go"), src.replace("订单创建", "订单创建（改过）").getBytes(gbk));
        AtlasSemantics.ApplyResult a = sem.apply(tmp);
        assertEquals(1, a.stale);
        assertTrue(new AtlasStore(tmp).readAiAnnotations().semantics.stream().anyMatch(x -> "flow".equals(x.kind) && x.stale));
    }

    @Test
    void missingTargetOrDriftedEvidenceIsStale(@TempDir Path tmp) throws Exception {
        project(tmp);
        AtlasSemantics sem = new AtlasSemantics();
        AtlasSemantics.EmitResult e = sem.emit(tmp);
        write(tmp, ".atlas/ai/semantics.json", semanticsFromPacks(e.dir).toString());
        assertEquals(0, sem.apply(tmp).stale);
        AtlasCheck check = new AtlasCheck();

        // 流不在模型里了：标注的目标没了
        AtlasStore.json().writeValue(tmp.resolve(".atlas/model/flows.json").toFile(), List.of());
        AtlasCheck.Result gone = check.run(tmp);
        assertEquals(3, gone.annotations);
        assertEquals(1, gone.staleAnnotations);
        assertEquals("f-1", gone.stale.get(0).get("target"));
        assertEquals(1, sem.apply(tmp).rejected, "apply 拒绝目标不存在的条目");

        // 流多了一个节点：标注依据的还是旧证据
        project(tmp);
        JsonNode flows = JSON.readTree(tmp.resolve(".atlas/model/flows.json").toFile());
        ObjectNode f = (ObjectNode) flows.get(0);
        ((ArrayNode) f.get("businessNodes")).add("e:pay");
        ((ArrayNode) f.get("nodeIds")).add("e:pay");
        JSON.writeValue(tmp.resolve(".atlas/model/flows.json").toFile(), flows);

        AtlasCheck.Result drifted = check.run(tmp);
        assertEquals(3, drifted.annotations);
        assertEquals(1, drifted.staleAnnotations);
        assertEquals("f-1", drifted.stale.get(0).get("target"));
        assertEquals(1, sem.apply(tmp).stale);
    }
}
