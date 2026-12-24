package com.atlas.server;

import com.atlas.contract.ContextDto;
import com.atlas.contract.FlowDetailDto;
import com.atlas.contract.FlowGraphDto;
import com.atlas.contract.FlowSummaryDto;
import com.atlas.contract.NodeDetailDto;
import com.atlas.contract.OverviewDto;
import com.atlas.contract.SearchHitDto;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.CommitInfo;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.FunctionalChange;
import com.atlas.spi.model.GraphModel;
import com.atlas.spi.model.RawEdge;
import com.atlas.spi.model.Resource;
import com.atlas.spi.model.VirtualRef;
import com.atlas.store.AtlasStore;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 查询服务：HTTP 与 MCP 共用同一套 Service。
 */
public class AtlasService {
    private final Path root;
    private GraphModel graph;
    private List<Flow> flows;
    private final Map<String, CodeEntity> entityById = new HashMap<>();
    private final Map<String, Component> componentById = new HashMap<>();
    private final Map<String, Resource> resourceById = new HashMap<>();
    private final Map<String, List<String>> nodeFlowIds = new LinkedHashMap<>();
    private final Map<String, Flow> flowById = new LinkedHashMap<>();
    private List<CommitInfo> commits = new ArrayList<>();
    private List<FunctionalChange> functionalChanges = new ArrayList<>();
    private List<VirtualRef> virtualRefs = new ArrayList<>();
    private final Map<String, List<RawEdge>> outEdges = new HashMap<>();
    private final Map<String, List<RawEdge>> inEdges = new HashMap<>();
    private final Map<String, List<CodeEntity>> entitiesByFile = new LinkedHashMap<>();
    private final Map<String, List<Component>> componentsByImpl = new HashMap<>();

    public AtlasService(Path root, GraphModel graph, List<Flow> flows) {
        this.root = root;
        this.graph = graph;
        this.flows = flows;
        loadExtras(root);
        rebuildIndex();
    }

    public static AtlasService load(Path root) throws IOException {
        AtlasStore store = new AtlasStore(root);
        return new AtlasService(root, store.loadGraph(), store.loadFlows());
    }

    public synchronized void reload(Path root, GraphModel graph, List<Flow> flows) {
        this.graph = graph;
        this.flows = flows;
        loadExtras(root);
        rebuildIndex();
    }

    private void loadExtras(Path root) {
        try {
            AtlasStore store = new AtlasStore(root);
            this.commits = store.loadCommits();
            this.functionalChanges = store.loadFunctionalChanges();
            this.virtualRefs = store.loadVirtualRefs();
        } catch (Exception e) {
            this.commits = new ArrayList<>();
            this.functionalChanges = new ArrayList<>();
            this.virtualRefs = new ArrayList<>();
        }
    }

    private void rebuildIndex() {
        entityById.clear();
        componentById.clear();
        resourceById.clear();
        nodeFlowIds.clear();
        flowById.clear();
        outEdges.clear();
        inEdges.clear();
        entitiesByFile.clear();
        componentsByImpl.clear();
        for (CodeEntity e : graph.entities) {
            entityById.put(e.id, e);
            String f = AtlasStore.fileOfLocation(e.location);
            if (f != null) entitiesByFile.computeIfAbsent(f, k -> new ArrayList<>()).add(e);
        }
        for (Component c : graph.components) {
            componentById.put(c.id, c);
            if (c.implRefs != null) {
                for (String ref : c.implRefs) {
                    componentsByImpl.computeIfAbsent(ref, k -> new ArrayList<>()).add(c);
                }
            }
        }
        for (Resource r : graph.resources) resourceById.put(r.id, r);
        for (RawEdge e : graph.edges) {
            if (e.from != null) outEdges.computeIfAbsent(e.from, k -> new ArrayList<>()).add(e);
            if (e.to != null) inEdges.computeIfAbsent(e.to, k -> new ArrayList<>()).add(e);
        }
        for (Flow f : flows) {
            flowById.put(f.id, f);
            for (String nid : f.nodeIds) {
                List<String> ids = nodeFlowIds.computeIfAbsent(nid, k -> new ArrayList<>());
                if (!ids.contains(f.id)) ids.add(f.id);
            }
        }
    }

    public Path root() {
        return root;
    }

    public GraphModel graph() {
        return graph;
    }

    public List<Flow> flows() {
        return flows;
    }

    public OverviewDto overview() {
        OverviewDto dto = new OverviewDto();
        dto.project = graph.project;
        dto.generatedAt = graph.generatedAt;
        dto.services = graph.services == null ? new ArrayList<>() : graph.services;
        dto.languages = graph.languages == null ? new ArrayList<>() : graph.languages;
        dto.entities = graph.entities.size();
        dto.flows = flows.size();
        dto.components = graph.components.size();
        dto.resources = graph.resources.size();
        for (Component c : graph.components) {
            dto.componentsByKind.merge(c.kind == null ? "unknown" : c.kind, 1, Integer::sum);
        }
        for (Flow f : flows) {
            dto.flowsByDomain.merge(f.domain == null ? "unknown" : f.domain, 1, Integer::sum);
            dto.flowsByKind.merge(f.kind == null ? "unknown" : f.kind, 1, Integer::sum);
        }
        return dto;
    }

    public List<FlowSummaryDto> listFlows(Set<String> ids, String domain, String kind, String readWrite) {
        List<FlowSummaryDto> out = new ArrayList<>();
        for (Flow f : flows) {
            if (ids != null && !ids.isEmpty() && !ids.contains(f.id)) continue;
            if (domain != null && !domain.isBlank() && !domain.equals(f.domain)) continue;
            if (kind != null && !kind.isBlank() && !kind.equals(f.kind)) continue;
            if (readWrite != null && !readWrite.isBlank() && !readWrite.equals(f.readWrite)) continue;
            out.add(summary(f));
        }
        return out;
    }

    public FlowSummaryDto summary(Flow f) {
        FlowSummaryDto s = new FlowSummaryDto();
        s.id = f.id;
        s.name = f.name;
        s.kind = f.kind;
        s.trigger = f.trigger;
        s.service = f.service;
        s.domain = f.domain;
        s.readWrite = f.readWrite;
        s.aliases = f.aliases;
        s.subflows = f.subflows;
        s.businessNodeCount = f.businessNodes == null ? 0 : f.businessNodes.size();
        s.collapsedComponentCount = f.collapsedComponents == null ? 0 : f.collapsedComponents.size();
        s.confidence = f.confidence;
        s.source = f.source;
        return s;
    }

    public FlowDetailDto getFlowDetail(String id) {
        Flow f = flowById.get(id);
        if (f == null) return null;
        FlowDetailDto dto = new FlowDetailDto();
        dto.flow = f;
        Set<String> nodes = new LinkedHashSet<>(f.nodeIds == null ? Collections.emptyList() : f.nodeIds);
        for (String nid : nodes) {
            CodeEntity e = entityById.get(nid);
            if (e != null) {
                dto.entities.add(e);
                continue;
            }
            Component c = componentById.get(nid);
            if (c != null) dto.components.add(c);
        }
        for (RawEdge edge : graph.edges) {
            if (nodes.contains(edge.from) && nodes.contains(edge.to)) dto.edges.add(edge);
        }
        return dto;
    }

    public FlowGraphDto flowGraph(List<String> ids) {
        List<Flow> selected = new ArrayList<>();
        if (ids == null || ids.isEmpty()) {
            selected.addAll(flows);
        } else {
            for (String id : ids) {
                Flow f = flowById.get(id);
                if (f != null) selected.add(f);
            }
        }
        FlowGraphDto dto = new FlowGraphDto();
        Map<String, Integer> count = new LinkedHashMap<>();
        Map<String, List<String>> selectedFlowIds = new LinkedHashMap<>();
        for (Flow f : selected) {
            dto.flowIds.add(f.id);
            for (String nid : f.nodeIds) {
                count.merge(nid, 1, Integer::sum);
                List<String> list = selectedFlowIds.computeIfAbsent(nid, k -> new ArrayList<>());
                if (!list.contains(f.id)) list.add(f.id);
            }
        }
        for (Map.Entry<String, Integer> e : count.entrySet()) {
            String nid = e.getKey();
            FlowGraphDto.NodeLite nl = nodeLite(nid);
            if (nl == null) continue;
            nl.flowIds = selectedFlowIds.getOrDefault(nid, new ArrayList<>());
            nl.shared = e.getValue() >= 2;
            if (nl.shared) dto.sharedNodeIds.add(nid);
            dto.nodes.add(nl);
        }
        Set<String> seenEdges = new LinkedHashSet<>();
        for (RawEdge edge : graph.edges) {
            if (!count.containsKey(edge.from) || !count.containsKey(edge.to)) continue;
            String key = edge.from + "->" + edge.to + ":" + edge.kind;
            if (!seenEdges.add(key)) continue;
            FlowGraphDto.EdgeLite el = new FlowGraphDto.EdgeLite();
            el.from = edge.from;
            el.to = edge.to;
            el.kind = edge.kind;
            el.collapsed = edge.collapsed;
            el.confidence = edge.confidence;
            dto.edges.add(el);
        }
        return dto;
    }

    private FlowGraphDto.NodeLite nodeLite(String id) {
        FlowGraphDto.NodeLite nl = new FlowGraphDto.NodeLite();
        CodeEntity e = entityById.get(id);
        if (e != null) {
            nl.id = e.id;
            nl.type = "entity";
            nl.name = e.name;
            nl.fullName = e.qualifiedName;
            nl.kind = e.kind;
            nl.layer = e.layer == null ? null : e.layer.name();
            nl.role = e.role;
            nl.service = e.service;
            nl.location = e.location;
            nl.folded = false;
            return nl;
        }
        Component c = componentById.get(id);
        if (c != null) {
            nl.id = c.id;
            nl.type = "component";
            nl.name = c.name;
            nl.fullName = c.name;
            nl.kind = c.kind;
            nl.layer = "http_endpoint".equals(c.kind) ? "ENTRY" : "COMPONENT";
            nl.role = c.framework;
            nl.service = c.service;
            nl.location = c.location;
            nl.folded = !"http_endpoint".equals(c.kind);
            nl.attributes = c.attributes;
            return nl;
        }
        return null;
    }

    public NodeDetailDto nodeDetail(String id) {
        NodeDetailDto dto = new NodeDetailDto();
        dto.id = id;
        CodeEntity e = entityById.get(id);
        Component c = componentById.get(id);
        if (e != null) {
            dto.type = "entity";
            dto.entity = e;
        } else if (c != null) {
            dto.type = "component";
            dto.component = c;
        } else {
            return null;
        }
        dto.flowIds = nodeFlowIds.getOrDefault(id, new ArrayList<>());
        for (String fid : dto.flowIds) {
            Flow f = flowById.get(fid);
            if (f != null) dto.flows.add(summary(f));
        }
        return dto;
    }

    public List<Component> components(String kind, String service) {
        List<Component> out = new ArrayList<>();
        for (Component c : graph.components) {
            if (kind != null && !kind.isBlank() && !kind.equals(c.kind)) continue;
            if (service != null && !service.isBlank() && !service.equals(c.service)) continue;
            out.add(c);
        }
        return out;
    }

    public List<SearchHitDto> search(String q) {
        List<SearchHitDto> hits = new ArrayList<>();
        if (q == null || q.isBlank()) return hits;
        String needle = q.toLowerCase();
        for (Flow f : flows) {
            if (contains(f.name, needle) || contains(f.trigger, needle) || contains(f.domain, needle)) {
                SearchHitDto h = new SearchHitDto();
                h.id = f.id;
                h.type = "flow";
                h.name = f.name;
                h.subtitle = f.kind + " · " + f.trigger;
                hits.add(h);
                if (hits.size() >= 50) break;
            }
        }
        for (CodeEntity e : graph.entities) {
            if (hits.size() >= 80) break;
            if (contains(e.name, needle) || contains(e.qualifiedName, needle)) {
                SearchHitDto h = new SearchHitDto();
                h.id = e.id;
                h.type = "entity";
                h.name = e.qualifiedName;
                h.subtitle = e.kind + " · " + e.layer;
                hits.add(h);
            }
        }
        for (Component c : graph.components) {
            if (hits.size() >= 120) break;
            if (contains(c.name, needle) || contains(String.valueOf(c.attributes), needle)) {
                SearchHitDto h = new SearchHitDto();
                h.id = c.id;
                h.type = "component";
                h.name = c.name;
                h.subtitle = c.kind + " · " + c.service;
                hits.add(h);
            }
        }
        for (Resource r : graph.resources) {
            if (hits.size() >= 150) break;
            if (contains(r.name, needle)) {
                SearchHitDto h = new SearchHitDto();
                h.id = r.id;
                h.type = "resource";
                h.name = r.name;
                h.subtitle = r.kind + " · " + r.operations;
                hits.add(h);
            }
        }
        return hits;
    }

    public ContextDto context(List<String> ids) {
        ContextDto dto = new ContextDto();
        List<String> target = ids == null || ids.isEmpty() ? new ArrayList<>(flowById.keySet()) : ids;
        for (String id : target) {
            FlowDetailDto d = getFlowDetail(id);
            if (d != null) dto.flows.add(d);
        }
        return dto;
    }

    private boolean contains(String s, String needle) {
        return s != null && s.toLowerCase().contains(needle);
    }

    // ================= 迁自 bizctx v0.1 的原有能力：变更链 / 文件卡 / 虚索引 / 影响面 / 历史 =================

    public List<CommitInfo> commits() {
        return commits;
    }

    public List<FunctionalChange> functionalChanges() {
        return functionalChanges;
    }

    public List<VirtualRef> virtualRefs() {
        return virtualRefs;
    }

    public Map<String, Object> changesView() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("functional", functionalChanges);
        m.put("commits", commits);
        m.put("commitCount", commits.size());
        m.put("functionalCount", functionalChanges.size());
        return m;
    }

    private static boolean touches(CommitInfo c, String file) {
        if (c == null || c.files == null || file == null) return false;
        for (CommitInfo.FileChange f : c.files) {
            if (file.equals(f.path) || file.equals(f.oldPath)) return true;
        }
        return false;
    }

    private String fileOfNode(String id) {
        CodeEntity e = entityById.get(id);
        if (e != null) {
            String f = AtlasStore.fileOfLocation(e.location);
            if (f != null) return f;
        }
        Component c = componentById.get(id);
        if (c != null) {
            String f = AtlasStore.fileOfLocation(c.location);
            if (f != null) return f;
            if (c.evidence != null) {
                for (var ev : c.evidence) if (ev.file != null && !ev.file.isBlank()) return ev.file.replace('\\', '/');
            }
        }
        Resource r = resourceById.get(id);
        if (r != null && r.evidence != null) {
            for (var ev : r.evidence) if (ev.file != null && !ev.file.isBlank()) return ev.file.replace('\\', '/');
        }
        return null;
    }

    /** 变更历史：节点（按所在文件）关联的 Git 提交 + 功能级变更。 */
    public Map<String, Object> history(String id) {
        if (!entityById.containsKey(id) && !componentById.containsKey(id) && !resourceById.containsKey(id)) return null;
        String file = fileOfNode(id);
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", id);
        m.put("file", file);
        List<CommitInfo> cs = new ArrayList<>();
        List<FunctionalChange> fc = new ArrayList<>();
        if (file != null) {
            for (CommitInfo c : commits) if (touches(c, file)) cs.add(c);
            for (FunctionalChange c : functionalChanges) {
                if (c.files != null && c.files.contains(file)) fc.add(c);
            }
        }
        m.put("commits", cs);
        m.put("changes", fc);
        return m;
    }

    private static final Set<String> IMPACT_EDGE_KINDS = Set.of("calls", "extends", "implements", "entry");

    /** 影响面：沿入边反向遍历（谁调用/继承/以它为入口），并汇总波及的业务流。 */
    public Map<String, Object> impact(String id, int depth) {
        if (!entityById.containsKey(id) && !componentById.containsKey(id)) return null;
        int maxDepth = Math.max(1, Math.min(depth <= 0 ? 3 : depth, 6));
        Map<String, Integer> depths = new LinkedHashMap<>();
        depths.put(id, 0);
        List<String> frontier = new ArrayList<>();
        frontier.add(id);
        for (int d = 1; d <= maxDepth && !frontier.isEmpty() && depths.size() < 200; d++) {
            List<String> next = new ArrayList<>();
            for (String cur : frontier) {
                for (RawEdge e : inEdges.getOrDefault(cur, Collections.emptyList())) {
                    if (e.kind == null || !IMPACT_EDGE_KINDS.contains(e.kind)) continue;
                    if (!depths.containsKey(e.from)) {
                        depths.put(e.from, d);
                        next.add(e.from);
                        if (depths.size() >= 200) break;
                    }
                }
                if (depths.size() >= 200) break;
            }
            frontier = next;
        }
        List<Map<String, Object>> nodes = new ArrayList<>();
        Set<String> flowIds = new LinkedHashSet<>();
        for (String nid : depths.keySet()) {
            FlowGraphDto.NodeLite nl = nodeLite(nid);
            if (nl != null) {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("id", nl.id);
                item.put("type", nl.type);
                item.put("name", nl.name);
                item.put("fullName", nl.fullName);
                item.put("kind", nl.kind);
                item.put("layer", nl.layer);
                item.put("service", nl.service);
                item.put("location", nl.location);
                item.put("depth", depths.get(nid));
                nodes.add(item);
            }
            flowIds.addAll(nodeFlowIds.getOrDefault(nid, Collections.emptyList()));
        }
        List<FlowSummaryDto> fl = new ArrayList<>();
        for (Flow f : flows) if (flowIds.contains(f.id)) fl.add(summary(f));
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", id);
        m.put("depth", maxDepth);
        m.put("nodeCount", nodes.size());
        m.put("nodes", nodes);
        m.put("flowCount", fl.size());
        m.put("flows", fl);
        return m;
    }

    /** 关联：虚索引里提到该节点的软引用 + 所在业务流。 */
    public Map<String, Object> related(String id) {
        if (!entityById.containsKey(id) && !componentById.containsKey(id) && !flowById.containsKey(id)) return null;
        List<VirtualRef> refs = new ArrayList<>();
        for (VirtualRef r : virtualRefs) {
            if (id.equals(r.from) || id.equals(r.to)) refs.add(r);
        }
        List<FlowSummaryDto> fl = new ArrayList<>();
        for (String fid : nodeFlowIds.getOrDefault(id, Collections.emptyList())) {
            Flow f = flowById.get(fid);
            if (f != null) fl.add(summary(f));
        }
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", id);
        m.put("refs", refs);
        m.put("flows", fl);
        return m;
    }

    /** 文件卡列表（来自实体的文件分组）。 */
    public List<Map<String, Object>> cardsList() {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map.Entry<String, List<CodeEntity>> en : entitiesByFile.entrySet()) {
            String file = en.getKey();
            List<CodeEntity> ents = en.getValue();
            int methods = 0, types = 0;
            String service = null, purpose = "";
            for (CodeEntity e : ents) {
                if (AtlasStore.isFunctionKind(e.kind)) methods++;
                else types++;
                if (service == null && e.service != null) service = e.service;
                if (purpose.isEmpty() && !AtlasStore.isFunctionKind(e.kind) && e.doc != null && !e.doc.isBlank()) {
                    purpose = e.doc.strip();
                }
            }
            if (purpose.isEmpty()) {
                for (CodeEntity e : ents) if (e.doc != null && !e.doc.isBlank()) { purpose = e.doc.strip(); break; }
            }
            Map<String, Object> c = new LinkedHashMap<>();
            c.put("file", file);
            c.put("service", service);
            c.put("classes", types);
            c.put("functions", methods);
            c.put("purpose", purpose.length() > 120 ? purpose.substring(0, 119) + "…" : purpose);
            out.add(c);
        }
        out.sort((a, b) -> String.valueOf(a.get("file")).compareTo(String.valueOf(b.get("file"))));
        return out;
    }

    /** 文件卡详情：文件卡 + 函数子卡（签名、调用/被调用、读写表、变更历史）+ 入口/依赖/影响面入口。 */
    public Map<String, Object> card(String file) {
        List<CodeEntity> ents = entitiesByFile.get(file);
        if (ents == null) return null;
        List<CodeEntity> types = new ArrayList<>();
        List<CodeEntity> methods = new ArrayList<>();
        Set<String> entityIds = new LinkedHashSet<>();
        String service = null;
        for (CodeEntity e : ents) {
            entityIds.add(e.id);
            if (service == null && e.service != null) service = e.service;
            if (AtlasStore.isFunctionKind(e.kind)) methods.add(e);
            else types.add(e);
        }
        String purpose = "";
        for (CodeEntity t : types) if (t.doc != null && !t.doc.isBlank()) { purpose = t.doc.strip(); break; }
        if (purpose.isEmpty()) {
            for (CodeEntity m : methods) if (m.doc != null && !m.doc.isBlank()) { purpose = m.doc.strip(); break; }
        }

        // 入口：implRefs 命中本文件实体的 http_endpoint 组件
        List<Map<String, Object>> endpoints = new ArrayList<>();
        for (Component c : graph.components) {
            if (!"http_endpoint".equals(c.kind) || c.implRefs == null) continue;
            boolean hit = false;
            for (String ref : c.implRefs) if (entityIds.contains(ref)) { hit = true; break; }
            if (!hit) continue;
            Map<String, Object> ep = new LinkedHashMap<>();
            ep.put("id", c.id);
            ep.put("name", c.name);
            ep.put("httpMethod", c.attributes == null ? null : c.attributes.get("httpMethod"));
            ep.put("path", c.attributes == null ? null : c.attributes.get("path"));
            ep.put("handler", c.attributes == null ? null : c.attributes.get("handler"));
            endpoints.add(ep);
        }

        // 涉及表：证据引用本文件的资源
        List<Map<String, Object>> tables = new ArrayList<>();
        for (Resource r : graph.resources) {
            boolean hit = false;
            if (r.evidence != null) {
                for (var ev : r.evidence) {
                    if (ev.file != null && file.equals(ev.file.replace('\\', '/'))) { hit = true; break; }
                }
            }
            if (!hit) continue;
            Map<String, Object> t = new LinkedHashMap<>();
            t.put("id", r.id);
            t.put("name", r.name);
            t.put("kind", r.kind);
            t.put("operations", r.operations);
            tables.add(t);
        }

        // 函数子卡
        List<Map<String, Object>> functions = new ArrayList<>();
        Map<String, Integer> depFiles = new LinkedHashMap<>();
        Map<String, Integer> callerFiles = new LinkedHashMap<>();
        for (CodeEntity m : methods) {
            List<Map<String, Object>> calls = new ArrayList<>();
            List<Map<String, Object>> calledBy = new ArrayList<>();
            for (RawEdge e : outEdges.getOrDefault(m.id, Collections.emptyList())) {
                if (!"calls".equals(e.kind)) continue;
                CodeEntity t = entityById.get(e.to);
                if (t == null) continue;
                Map<String, Object> c = new LinkedHashMap<>();
                c.put("id", t.id);
                c.put("name", t.name);
                c.put("qualifiedName", t.qualifiedName);
                c.put("location", t.location);
                calls.add(c);
                String tf = AtlasStore.fileOfLocation(t.location);
                if (tf != null && !tf.equals(file)) depFiles.merge(tf, 1, Integer::sum);
            }
            for (RawEdge e : inEdges.getOrDefault(m.id, Collections.emptyList())) {
                if (!"calls".equals(e.kind)) continue;
                CodeEntity s = entityById.get(e.from);
                if (s == null) continue;
                Map<String, Object> c = new LinkedHashMap<>();
                c.put("id", s.id);
                c.put("name", s.name);
                c.put("qualifiedName", s.qualifiedName);
                c.put("location", s.location);
                calledBy.add(c);
                String sf = AtlasStore.fileOfLocation(s.location);
                if (sf != null && !sf.equals(file)) callerFiles.merge(sf, 1, Integer::sum);
            }
            Map<String, Object> fn = new LinkedHashMap<>();
            fn.put("id", m.id);
            fn.put("name", m.name);
            fn.put("qualifiedName", m.qualifiedName);
            fn.put("signature", AtlasStore.signature(m));
            fn.put("doc", m.doc);
            fn.put("layer", m.layer == null ? null : m.layer.name());
            fn.put("line", AtlasStore.lineOfLocation(m.location));
            List<String> anns = new ArrayList<>();
            if (m.annotations != null) for (var a : m.annotations) anns.add(a.name);
            fn.put("annotations", anns);
            fn.put("callCount", calls.size());
            fn.put("calledByCount", calledBy.size());
            fn.put("calls", calls);
            fn.put("calledBy", calledBy);
            functions.add(fn);
        }
        functions.sort((a, b) -> Integer.compare((int) b.get("calledByCount"), (int) a.get("calledByCount")));

        List<Map<String, Object>> typeList = new ArrayList<>();
        for (CodeEntity t : types) {
            Map<String, Object> x = new LinkedHashMap<>();
            x.put("id", t.id);
            x.put("kind", t.kind);
            x.put("name", t.name);
            x.put("doc", t.doc);
            x.put("line", AtlasStore.lineOfLocation(t.location));
            x.put("layer", t.layer == null ? null : t.layer.name());
            typeList.add(x);
        }

        List<CommitInfo> cs = new ArrayList<>();
        for (CommitInfo c : commits) if (touches(c, file)) cs.add(c);
        List<FunctionalChange> fcs = new ArrayList<>();
        for (FunctionalChange c : functionalChanges) {
            if (c.files != null && c.files.contains(file)) fcs.add(c);
        }

        Map<String, Object> m = new LinkedHashMap<>();
        m.put("file", file);
        m.put("service", service);
        m.put("purpose", purpose);
        m.put("types", typeList);
        m.put("endpoints", endpoints);
        m.put("tables", tables);
        m.put("dependencies", sortedCounts(depFiles, 8));
        m.put("dependents", sortedCounts(callerFiles, 8));
        m.put("functions", functions);
        m.put("commits", cs);
        m.put("changes", fcs);
        return m;
    }

    private static List<Map<String, Object>> sortedCounts(Map<String, Integer> src, int limit) {
        List<Map.Entry<String, Integer>> list = new ArrayList<>(src.entrySet());
        list.sort((a, b) -> Integer.compare(b.getValue(), a.getValue()));
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map.Entry<String, Integer> e : list) {
            if (out.size() >= limit) break;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("file", e.getKey());
            m.put("count", e.getValue());
            out.add(m);
        }
        return out;
    }

    /** 导出 Markdown 概览（.atlas/reports/overview.md）。 */
    public String exportMarkdown() {
        StringBuilder sb = new StringBuilder();
        long methods = graph.entities.stream().filter(e -> "method".equals(e.kind)).count();
        sb.append("# ").append(graph.project).append(" · 星图 Atlas 概览\n\n");
        sb.append("- 生成时间：").append(graph.generatedAt).append("\n");
        sb.append("- 实体：").append(graph.entities.size()).append("（方法 ").append(methods).append("）\n");
        sb.append("- 通用组件：").append(graph.components.size()).append("；资源：").append(graph.resources.size())
                .append("；业务流：").append(flows.size()).append("；Git 提交：").append(commits.size())
                .append("；功能级变更：").append(functionalChanges.size()).append("；虚索引：").append(virtualRefs.size()).append("\n");
        if (graph.services != null) sb.append("- 服务：").append(String.join("、", graph.services)).append("\n");
        Map<String, Integer> ck = new LinkedHashMap<>();
        for (Component c : graph.components) ck.merge(c.kind == null ? "unknown" : c.kind, 1, Integer::sum);
        StringBuilder cks = new StringBuilder();
        for (Map.Entry<String, Integer> e : ck.entrySet()) {
            if (cks.length() > 0) cks.append("、");
            cks.append(e.getKey()).append(" ×").append(e.getValue());
        }
        sb.append("- 组件分布：").append(cks).append("\n\n");

        sb.append("## 业务流（").append(flows.size()).append("）\n\n");
        for (Flow f : flows) {
            sb.append("- **").append(f.name).append("** `").append(f.id).append("` [").append(f.kind).append("] ")
                    .append(f.trigger == null ? "" : f.trigger)
                    .append(" · domain=").append(f.domain)
                    .append(" · ").append(f.readWrite).append("\n");
        }
        if (!functionalChanges.isEmpty()) {
            sb.append("\n## 功能级变更\n\n");
            for (FunctionalChange c : functionalChanges) {
                sb.append("- **").append(c.title).append("**")
                        .append(c.intent == null || c.intent.isBlank() ? "" : " — " + c.intent).append("\n");
                if (c.files != null && !c.files.isEmpty()) sb.append("  - 文件：").append(String.join(", ", c.files)).append("\n");
                if (c.commits != null && !c.commits.isEmpty()) sb.append("  - 提交：").append(String.join(", ", c.commits)).append("\n");
            }
        }
        if (!virtualRefs.isEmpty()) {
            sb.append("\n## 虚索引\n\n");
            for (VirtualRef r : virtualRefs) {
                sb.append("- [").append(r.kind).append("] ").append(r.label == null ? "" : r.label)
                        .append(" : `").append(r.from).append("` → `").append(r.to).append("`")
                        .append(r.note == null || r.note.isBlank() ? "" : " — " + r.note).append("\n");
            }
        }
        return sb.toString();
    }

    public static Set<String> parseCsv(String csv) {
        Set<String> set = new LinkedHashSet<>();
        if (csv == null || csv.isBlank()) return set;
        for (String s : csv.split(",")) if (!s.isBlank()) set.add(s.trim());
        return set;
    }

    public static List<String> parseCsvList(String csv) {
        return new ArrayList<>(parseCsv(csv));
    }
}
