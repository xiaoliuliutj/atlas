package com.atlas.spring;

import com.atlas.spi.FrameworkAdapter;
import com.atlas.spi.ProjectContext;
import com.atlas.spi.model.AnnotationInfo;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Evidence;
import com.atlas.spi.model.FactBatch;
import com.atlas.spi.model.FrameworkResult;
import com.atlas.spi.model.RawCall;
import com.atlas.spi.model.Resource;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;
import org.yaml.snakeyaml.Yaml;

import javax.xml.parsers.DocumentBuilderFactory;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Spring 框架适配器：把 Java 事实映射为标准通用组件
 * （http_endpoint / rpc / db / mq / scheduler / gateway）与资源（table / topic）。
 */
public class SpringFrameworkAdapter implements FrameworkAdapter {

    private static final Set<String> MAPPING_ANNS = Set.of(
            "RequestMapping", "GetMapping", "PostMapping", "PutMapping", "DeleteMapping", "PatchMapping");
    private static final Set<String> MQ_LISTENER_ANNS = Set.of(
            "RabbitListener", "KafkaListener", "RocketMQMessageListener", "JmsListener", "StreamListener");
    private static final Set<String> SEND_CALL_NAMES = Set.of(
            "convertAndSend", "send", "syncSend", "asyncSend", "sendOneWay", "sendMessage",
            "sendMessageInTransaction", "sendDelayMessage");
    private static final Pattern TABLE_PATTERN = Pattern.compile(
            "(?i)\\b(?:from|join|into|update)\\s+([`a-zA-Z_][\\w$]*(?:\\.[`a-zA-Z_][\\w$]*)?)");
    private static final Set<String> SQL_STOP_WORDS = Set.of("select", "dual", "set", "values", "where", "table");

    @Override
    public String id() {
        return "spring";
    }

    @Override
    public List<String> languages() {
        return List.of("java");
    }

    @Override
    public boolean detect(ProjectContext ctx, FactBatch facts) {
        for (CodeEntity e : facts.entities) {
            if (!isType(e)) continue;
            for (String ann : List.of("RestController", "Controller", "FeignClient", "Mapper", "SpringBootApplication",
                    "RequestMapping", "Service", "Component", "Configuration")) {
                if (e.hasAnnotation(ann)) return true;
            }
        }
        return false;
    }

    private static class SqlInfo {
        Set<String> tables = new LinkedHashSet<>();
        String operation = "read";
        String file;
    }

    private static class MapperXml {
        Set<String> allTables = new LinkedHashSet<>();
        Map<String, SqlInfo> byMethod = new HashMap<>();
        String file;
    }

    @Override
    public FrameworkResult extract(ProjectContext ctx, FactBatch facts) {
        FrameworkResult res = new FrameworkResult();
        Map<String, CodeEntity> entityById = new HashMap<>();
        Map<String, List<CodeEntity>> methodsByClass = new HashMap<>();
        for (CodeEntity e : facts.entities) {
            entityById.put(e.id, e);
            if ("method".equals(e.kind) && e.parentId != null) {
                methodsByClass.computeIfAbsent(e.parentId, k -> new ArrayList<>()).add(e);
            }
        }
        Map<String, Resource> resources = new LinkedHashMap<>();

        extractHttpEndpoints(facts, methodsByClass, res);
        extractFeign(facts, methodsByClass, res);
        Map<String, MapperXml> mapperXmls = parseMapperXmls(ctx);
        extractMyBatis(facts, methodsByClass, mapperXmls, res, resources);
        extractMqListeners(facts, res, resources);
        extractMqProducers(facts, res, resources);
        extractSchedulers(facts, res);
        extractGateways(ctx, res);

        res.resources.addAll(resources.values());
        return res;
    }

    private void extractHttpEndpoints(FactBatch facts, Map<String, List<CodeEntity>> methodsByClass, FrameworkResult res) {
        for (CodeEntity c : facts.entities) {
            if (!isType(c)) continue;
            boolean controller = c.hasAnnotation("RestController") || c.hasAnnotation("Controller");
            if (!controller) continue;
            List<String> basePaths = pathsOf(c.annotation("RequestMapping"));
            if (basePaths.isEmpty()) basePaths = List.of("");
            for (CodeEntity m : methodsByClass.getOrDefault(c.id, Collections.emptyList())) {
                AnnotationInfo mapAnn = mappingAnnotation(m);
                if (mapAnn == null) continue;
                String httpMethod = httpMethodOf(mapAnn);
                List<String> paths = pathsOf(mapAnn);
                if (paths.isEmpty()) paths = List.of("");
                for (String base : basePaths) {
                    for (String p : paths) {
                        String full = joinPath(base, p);
                        Component comp = new Component();
                        comp.kind = "http_endpoint";
                        comp.framework = "spring-mvc";
                        comp.service = c.service;
                        comp.name = httpMethod + " " + full;
                        comp.id = "http-" + hash8(c.service + "|" + httpMethod + "|" + full + "|" + m.id);
                        comp.attributes.put("httpMethod", httpMethod);
                        comp.attributes.put("path", full);
                        comp.attributes.put("handler", c.name + "." + m.name);
                        comp.attributes.put("handlerEntityId", m.id);
                        comp.attributes.put("service", c.service);
                        comp.implRefs.add(m.id);
                        comp.location = m.location;
                        comp.confidence = 0.95;
                        comp.evidence.add(new Evidence(fileOf(m.location), lineOf(m.location), "spring:" + mapAnn.name,
                                "HTTP " + httpMethod + " " + full));
                        res.components.add(comp);
                        res.entryComponentIds.add(comp.id);
                    }
                }
            }
        }
    }

    private void extractFeign(FactBatch facts, Map<String, List<CodeEntity>> methodsByClass, FrameworkResult res) {
        for (CodeEntity c : facts.entities) {
            if (!isType(c)) continue;
            AnnotationInfo ann = c.annotation("FeignClient");
            if (ann == null) continue;
            String target = firstNonBlank(ann.attr("name"), ann.attr("value"), ann.attr("contextId"));
            if (target == null) {
                for (String key : ann.attrs.keySet()) {
                    if ("name".equalsIgnoreCase(key) || "value".equalsIgnoreCase(key)) {
                        target = ann.attrs.get(key);
                    }
                }
            }
            if (target == null) target = c.name;
            String base = firstNonBlank(ann.attr("path"), "");
            for (CodeEntity m : methodsByClass.getOrDefault(c.id, Collections.emptyList())) {
                AnnotationInfo mapAnn = mappingAnnotation(m);
                String httpMethod = mapAnn == null ? "ANY" : httpMethodOf(mapAnn);
                List<String> paths = mapAnn == null ? List.of("/" + m.name) : pathsOf(mapAnn);
                if (paths.isEmpty()) paths = List.of("");
                for (String p : paths) {
                    String full = joinPath(base, p);
                    Component comp = new Component();
                    comp.kind = "rpc";
                    comp.framework = "spring-cloud-openfeign";
                    comp.service = c.service;
                    comp.name = c.name + "." + m.name;
                    comp.id = "rpc-" + hash8(c.service + "|" + c.id + "|" + m.id + "|" + full);
                    comp.attributes.put("protocol", "feign");
                    comp.attributes.put("targetService", target);
                    comp.attributes.put("httpMethod", httpMethod);
                    comp.attributes.put("path", full);
                    comp.attributes.put("clientClass", c.qualifiedName);
                    comp.attributes.put("method", m.name);
                    comp.implRefs.add(m.id);
                    comp.location = m.location;
                    comp.confidence = 0.9;
                    comp.evidence.add(new Evidence(fileOf(m.location), lineOf(m.location), "spring:FeignClient",
                            "Feign -> " + target + " " + httpMethod + " " + full));
                    res.components.add(comp);
                }
            }
        }
    }

    private void extractMyBatis(FactBatch facts, Map<String, List<CodeEntity>> methodsByClass,
                                Map<String, MapperXml> mapperXmls, FrameworkResult res, Map<String, Resource> resources) {
        for (CodeEntity c : facts.entities) {
            if (!isType(c)) continue;
            boolean mapper = c.hasAnnotation("Mapper") || (c.role != null && c.role.contains("mapper"))
                    || (c.qualifiedName != null && (c.qualifiedName.contains(".mapper.") || c.qualifiedName.contains(".dao.")));
            if (!mapper) continue;
            MapperXml xml = mapperXmls.get(c.qualifiedName);
            for (CodeEntity m : methodsByClass.getOrDefault(c.id, Collections.emptyList())) {
                SqlInfo info = null;
                String source = "unknown";
                if (xml != null && xml.byMethod.containsKey(m.name)) {
                    info = xml.byMethod.get(m.name);
                    source = "xml";
                }
                if (info == null || info.tables.isEmpty()) {
                    SqlInfo annInfo = sqlFromMethodAnnotations(m);
                    if (annInfo != null && !annInfo.tables.isEmpty()) {
                        info = annInfo;
                        source = "annotation";
                    }
                }
                Set<String> tables = new LinkedHashSet<>();
                if (info != null) tables.addAll(info.tables);
                if (tables.isEmpty() && xml != null) {
                    tables.addAll(xml.allTables);
                    if (!tables.isEmpty()) source = "xml-fragment";
                }
                String op = operationFromMethod(m, info);
                Component comp = new Component();
                comp.kind = "db";
                comp.framework = "mybatis";
                comp.service = c.service;
                comp.name = c.name + "." + m.name;
                comp.id = "db-" + hash8(c.service + "|" + c.id + "|" + m.name);
                comp.attributes.put("mapper", c.qualifiedName);
                comp.attributes.put("method", m.name);
                comp.attributes.put("tables", new ArrayList<>(tables));
                comp.attributes.put("operation", op);
                comp.attributes.put("sqlSource", source);
                comp.implRefs.add(m.id);
                comp.location = m.location;
                comp.confidence = tables.isEmpty() ? 0.55 : ("xml".equals(source) ? 0.88 : 0.78);
                comp.evidence.add(new Evidence(fileOf(m.location), lineOf(m.location), "mybatis:mapper",
                        "Mapper " + c.name + "." + m.name + " op=" + op + (tables.isEmpty() ? "" : " tables=" + tables)));
                res.components.add(comp);

                for (String t : tables) {
                    Resource r = resources.computeIfAbsent("table:" + t, k -> {
                        Resource nr = new Resource();
                        nr.id = "table:" + t;
                        nr.kind = "table";
                        nr.name = t;
                        nr.service = c.service;
                        return nr;
                    });
                    String rop = "write".equals(op) ? "write" : "read";
                    if (!r.operations.contains(rop)) r.operations.add(rop);
                    r.evidence.add(new Evidence(fileOf(m.location), lineOf(m.location), "mybatis:table",
                            c.name + "." + m.name + " -> " + t));
                }
            }
        }
    }

    private void extractMqListeners(FactBatch facts, FrameworkResult res, Map<String, Resource> resources) {
        for (CodeEntity m : facts.entities) {
            if (!"method".equals(m.kind)) continue;
            AnnotationInfo ann = null;
            for (String a : MQ_LISTENER_ANNS) {
                ann = m.annotation(a);
                if (ann != null) break;
            }
            if (ann == null) continue;
            String topic = firstNonBlank(ann.attr("queues"), ann.attr("topics"), ann.attr("topic"),
                    ann.attr("destination"), ann.attr("value"));
            if (topic == null) topic = "unknown-topic";
            String group = firstNonBlank(ann.attr("groupId"), ann.attr("consumerGroup"), ann.attr("group"), "");
            String framework = switch (ann.name) {
                case "RabbitListener" -> "spring-rabbit";
                case "KafkaListener" -> "spring-kafka";
                case "RocketMQMessageListener" -> "rocketmq-spring";
                default -> "spring-messaging";
            };
            Component comp = new Component();
            comp.kind = "mq";
            comp.framework = framework;
            comp.service = m.service;
            comp.name = "MQ " + topic;
            comp.id = "mq-" + hash8(m.service + "|consume|" + topic + "|" + m.id);
            comp.attributes.put("direction", "consume");
            comp.attributes.put("topic", topic);
            comp.attributes.put("group", group);
            comp.attributes.put("handler", m.parentId == null ? m.name : m.parentId.replace("class:", "") + "." + m.name);
            comp.attributes.put("handlerEntityId", m.id);
            comp.implRefs.add(m.id);
            comp.location = m.location;
            comp.confidence = 0.92;
            comp.evidence.add(new Evidence(fileOf(m.location), lineOf(m.location), "spring:" + ann.name,
                    "MQ consume " + topic));
            res.components.add(comp);
            res.entryComponentIds.add(comp.id);
            addTopicResource(resources, topic, "consume", m.service, m.location);
        }
    }

    private void extractMqProducers(FactBatch facts, FrameworkResult res, Map<String, Resource> resources) {
        Set<String> seen = new HashSet<>();
        for (RawCall rc : facts.calls) {
            if (!SEND_CALL_NAMES.contains(rc.name)) continue;
            String scope = rc.scope == null ? "" : rc.scope.toLowerCase();
            boolean mqHint = scope.contains("template") || scope.contains("producer") || scope.contains("mq")
                    || scope.contains("kafka") || scope.contains("rabbit") || scope.contains("rocket") || scope.contains("jms");
            if (!mqHint) continue;
            String topic = null;
            for (String a : rc.args) {
                if (a != null && !a.isBlank() && !a.contains(" ") && !a.contains("(") && !a.equals("null")) {
                    topic = a;
                    break;
                }
            }
            if (topic == null) topic = "unknown-topic";
            String key = rc.fromMethodId + "|" + topic;
            if (!seen.add(key)) continue;
            Component comp = new Component();
            comp.kind = "mq";
            comp.framework = "spring-messaging";
            comp.service = rc.service;
            comp.name = "MQ " + topic + " (produce)";
            comp.id = "mq-" + hash8(rc.service + "|produce|" + topic + "|" + rc.fromMethodId);
            comp.attributes.put("direction", "produce");
            comp.attributes.put("topic", topic);
            comp.implRefs.add(rc.fromMethodId);
            comp.location = rc.location;
            comp.confidence = 0.7;
            comp.evidence.add(new Evidence(fileOf(rc.location), lineOf(rc.location), "spring:mq_produce",
                    rc.scope + "." + rc.name + " -> " + topic));
            res.components.add(comp);
            addTopicResource(resources, topic, "produce", rc.service, rc.location);
        }
    }

    private void extractSchedulers(FactBatch facts, FrameworkResult res) {
        for (CodeEntity m : facts.entities) {
            if (!"method".equals(m.kind)) continue;
            AnnotationInfo ann = m.annotation("Scheduled");
            if (ann == null) continue;
            String cron = firstNonBlank(ann.attr("cron"), ann.attr("fixedRate"), ann.attr("fixedDelay"), "");
            Component comp = new Component();
            comp.kind = "scheduler";
            comp.framework = "spring-scheduling";
            comp.service = m.service;
            comp.name = "Scheduled " + m.name;
            comp.id = "sched-" + hash8(m.service + "|" + m.id + "|" + cron);
            comp.attributes.put("cron", cron);
            comp.attributes.put("handlerEntityId", m.id);
            comp.attributes.put("method", m.name);
            comp.implRefs.add(m.id);
            comp.location = m.location;
            comp.confidence = 0.95;
            comp.evidence.add(new Evidence(fileOf(m.location), lineOf(m.location), "spring:Scheduled",
                    "cron=" + cron));
            res.components.add(comp);
            res.entryComponentIds.add(comp.id);
        }
    }

    @SuppressWarnings("unchecked")
    private void extractGateways(ProjectContext ctx, FrameworkResult res) {
        for (Path p : ctx.files) {
            String fn = p.getFileName().toString();
            if (!(fn.endsWith(".yml") || fn.endsWith(".yaml"))) continue;
            if (fn.contains("bootstrap") || fn.contains("application") || true) {
                try {
                    String text = Files.readString(p, StandardCharsets.UTF_8);
                    if (!text.contains("gateway") && !text.contains("routes")) continue;
                    Object loaded;
                    try (Reader r = Files.newBufferedReader(p, StandardCharsets.UTF_8)) {
                        loaded = new Yaml().load(r);
                    }
                    Object routesObj = dig(loaded, "spring", "cloud", "gateway", "routes");
                    if (!(routesObj instanceof List<?> routes)) continue;
                    String rel = ctx.relative(p);
                    String service = guessGatewayService(ctx, rel);
                    for (Object ro : routes) {
                        if (!(ro instanceof Map<?, ?> route)) continue;
                        Object idObj = route.get("id");
                        String routeId = idObj == null ? ("route-" + (res.components.size() + 1)) : String.valueOf(idObj);
                        Object uri = route.get("uri");
                        Object predicates = route.get("predicates");
                        Object filters = route.get("filters");
                        Component comp = new Component();
                        comp.kind = "gateway";
                        comp.framework = "spring-cloud-gateway";
                        comp.service = service;
                        comp.name = "API 网关 · " + routeId;
                        comp.id = "gw-" + hash8(service + "|" + routeId + "|" + uri);
                        comp.attributes.put("routeId", routeId);
                        comp.attributes.put("uri", uri == null ? "" : String.valueOf(uri));
                        comp.attributes.put("predicates", stringifyList(predicates));
                        comp.attributes.put("filters", stringifyList(filters));
                        comp.location = rel + ":" + findLine(text, String.valueOf(routeId));
                        comp.confidence = 0.9;
                        comp.evidence.add(new Evidence(rel, findLine(text, String.valueOf(routeId)),
                                "spring-cloud-gateway", "route " + routeId + " -> " + uri));
                        res.components.add(comp);
                    }
                } catch (Exception ignored) {
                }
            }
        }
    }

    private List<String> stringifyList(Object o) {
        List<String> out = new ArrayList<>();
        if (o instanceof List<?> list) {
            for (Object x : list) if (x != null) out.add(String.valueOf(x));
        } else if (o != null) {
            out.add(String.valueOf(o));
        }
        return out;
    }

    private void addTopicResource(Map<String, Resource> resources, String topic, String op, String service, String location) {
        Resource r = resources.computeIfAbsent("topic:" + topic, k -> {
            Resource nr = new Resource();
            nr.id = "topic:" + topic;
            nr.kind = "topic";
            nr.name = topic;
            nr.service = service;
            return nr;
        });
        if (!r.operations.contains(op)) r.operations.add(op);
        r.evidence.add(new Evidence(fileOf(location), lineOf(location), "mq:topic", op + " " + topic));
    }

    // ---------- Mapper XML ----------

    private Map<String, MapperXml> parseMapperXmls(ProjectContext ctx) {
        Map<String, MapperXml> out = new LinkedHashMap<>();
        for (Path p : ctx.files) {
            String fn = p.getFileName().toString().toLowerCase();
            if (!fn.endsWith(".xml")) continue;
            String rel = ctx.relative(p);
            if (!rel.contains("/mapper/") && !fn.contains("mapper")) continue;
            try {
                String text = Files.readString(p, StandardCharsets.UTF_8);
                if (!text.contains("<mapper")) continue;
                DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();
                dbf.setValidating(false);
                dbf.setFeature("http://apache.org/xml/features/nonvalidating/load-external-dtd", false);
                dbf.setFeature("http://xml.org/sax/features/external-general-entities", false);
                dbf.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
                Document doc = dbf.newDocumentBuilder().parse(p.toFile());
                Element root = doc.getDocumentElement();
                if (!"mapper".equals(root.getNodeName())) continue;
                String ns = root.getAttribute("namespace");
                if (ns == null || ns.isBlank()) continue;
                MapperXml mx = out.computeIfAbsent(ns, k -> new MapperXml());
                mx.file = rel;
                NodeList children = root.getChildNodes();
                for (int i = 0; i < children.getLength(); i++) {
                    Node n = children.item(i);
                    if (n.getNodeType() != Node.ELEMENT_NODE) continue;
                    Element el = (Element) n;
                    String tag = el.getNodeName();
                    String sqlText = el.getTextContent();
                    Set<String> tables = extractTables(sqlText);
                    mx.allTables.addAll(tables);
                    if (List.of("select", "insert", "update", "delete").contains(tag)) {
                        String id = el.getAttribute("id");
                        if (id == null || id.isBlank()) continue;
                        SqlInfo si = mx.byMethod.computeIfAbsent(id, k -> new SqlInfo());
                        si.tables.addAll(tables);
                        si.operation = "select".equals(tag) ? "read" : "write";
                        si.file = rel;
                    }
                }
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    private Set<String> extractTables(String sql) {
        Set<String> tables = new LinkedHashSet<>();
        if (sql == null) return tables;
        Matcher m = TABLE_PATTERN.matcher(sql);
        while (m.find()) {
            String t = m.group(1);
            int dot = t.lastIndexOf('.');
            if (dot >= 0) t = t.substring(dot + 1);
            t = t.replace("`", "").trim();
            if (t.isEmpty() || SQL_STOP_WORDS.contains(t.toLowerCase())) continue;
            tables.add(t);
        }
        return tables;
    }

    private SqlInfo sqlFromMethodAnnotations(CodeEntity m) {
        for (String a : List.of("Select", "Insert", "Update", "Delete")) {
            AnnotationInfo ann = m.annotation(a);
            if (ann == null) continue;
            String sql = ann.attr("value");
            if (sql == null && !ann.attrs.isEmpty()) sql = ann.attrs.values().iterator().next();
            SqlInfo si = new SqlInfo();
            si.tables.addAll(extractTables(sql));
            si.operation = "Select".equals(a) ? "read" : "write";
            return si;
        }
        return null;
    }

    private String operationFromMethod(CodeEntity m, SqlInfo info) {
        if (info != null && info.operation != null && !info.tables.isEmpty()) return info.operation;
        String n = m.name == null ? "" : m.name.toLowerCase();
        if (n.startsWith("insert") || n.startsWith("add") || n.startsWith("save") || n.startsWith("create")
                || n.startsWith("update") || n.startsWith("edit") || n.startsWith("modify")
                || n.startsWith("delete") || n.startsWith("remove") || n.startsWith("del") || n.startsWith("batch")) {
            return "write";
        }
        return "read";
    }

    // ---------- helpers ----------

    private boolean isType(CodeEntity e) {
        return "class".equals(e.kind) || "interface".equals(e.kind) || "enum".equals(e.kind) || "record".equals(e.kind);
    }

    private AnnotationInfo mappingAnnotation(CodeEntity m) {
        for (String a : MAPPING_ANNS) {
            AnnotationInfo ann = m.annotation(a);
            if (ann != null) return ann;
        }
        return null;
    }

    private List<String> pathsOf(AnnotationInfo ann) {
        if (ann == null) return new ArrayList<>();
        String v = firstNonBlank(ann.attr("value"), ann.attr("path"));
        if (v == null) return new ArrayList<>();
        List<String> out = new ArrayList<>();
        for (String part : v.split(",")) {
            String s = part.trim();
            if (s.startsWith("{") && s.endsWith("}") && s.length() >= 2) s = s.substring(1, s.length() - 1).trim();
            if (s.startsWith("\"") && s.endsWith("\"") && s.length() >= 2) s = s.substring(1, s.length() - 1);
            out.add(s);
        }
        return out;
    }

    private String httpMethodOf(AnnotationInfo ann) {
        return switch (ann.name) {
            case "GetMapping" -> "GET";
            case "PostMapping" -> "POST";
            case "PutMapping" -> "PUT";
            case "DeleteMapping" -> "DELETE";
            case "PatchMapping" -> "PATCH";
            default -> {
                String m = ann.attr("method");
                if (m == null || m.isBlank()) yield "ANY";
                Matcher matcher = Pattern.compile("RequestMethod\\.(\\w+)").matcher(m);
                if (matcher.find()) yield matcher.group(1);
                String up = m.trim().replace("\"", "").toUpperCase();
                yield up.isEmpty() ? "ANY" : up;
            }
        };
    }

    private String joinPath(String a, String b) {
        String x = a == null ? "" : a.trim();
        String y = b == null ? "" : b.trim();
        if (!x.startsWith("/") && !x.isEmpty()) x = "/" + x;
        if (!y.startsWith("/") && !y.isEmpty()) y = "/" + y;
        String full = (x + y).replaceAll("/{2,}", "/");
        if (full.isEmpty()) full = "/";
        if (full.length() > 1 && full.endsWith("/")) full = full.substring(0, full.length() - 1);
        return full;
    }

    private String firstNonBlank(String... vals) {
        for (String v : vals) if (v != null && !v.isBlank()) return v;
        return null;
    }

    private String fileOf(String location) {
        if (location == null) return null;
        int i = location.lastIndexOf(':');
        return i > 0 ? location.substring(0, i) : location;
    }

    private int lineOf(String location) {
        if (location == null) return 0;
        int i = location.lastIndexOf(':');
        if (i > 0) {
            try {
                return Integer.parseInt(location.substring(i + 1));
            } catch (Exception ignored) {
            }
        }
        return 0;
    }

    private String hash8(String s) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] d = md.digest(s.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 4; i++) sb.append(String.format("%02x", d[i]));
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(s.hashCode());
        }
    }

    private Object dig(Object root, String... keys) {
        Object cur = root;
        for (String k : keys) {
            if (!(cur instanceof Map<?, ?> m)) return null;
            cur = m.get(k);
        }
        return cur;
    }

    private int findLine(String text, String needle) {
        if (text == null || needle == null || needle.isEmpty()) return 1;
        String[] lines = text.split("\\r?\\n");
        for (int i = 0; i < lines.length; i++) {
            if (lines[i].contains(needle)) return i + 1;
        }
        return 1;
    }

    private String guessGatewayService(ProjectContext ctx, String rel) {
        for (String seg : rel.split("/")) {
            if (seg.toLowerCase().contains("gateway")) return seg;
        }
        if (ctx.config.project != null && ctx.config.project.name != null && !ctx.config.project.name.isBlank()) {
            return ctx.config.project.name;
        }
        return ctx.root.getFileName() == null ? "gateway" : ctx.root.getFileName().toString();
    }
}
