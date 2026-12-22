package com.atlas.server;

import com.atlas.contract.ContextDto;
import com.atlas.contract.FlowDetailDto;
import com.atlas.contract.FlowGraphDto;
import com.atlas.contract.FlowSummaryDto;
import com.atlas.contract.NodeDetailDto;
import com.atlas.contract.OverviewDto;
import com.atlas.contract.SearchHitDto;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.GraphModel;
import com.atlas.spi.model.RawEdge;
import com.atlas.spi.model.Resource;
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

    public AtlasService(Path root, GraphModel graph, List<Flow> flows) {
        this.root = root;
        this.graph = graph;
        this.flows = flows;
        rebuildIndex();
    }

    public static AtlasService load(Path root) throws IOException {
        AtlasStore store = new AtlasStore(root);
        return new AtlasService(root, store.loadGraph(), store.loadFlows());
    }

    public synchronized void reload(Path root, GraphModel graph, List<Flow> flows) {
        this.graph = graph;
        this.flows = flows;
        rebuildIndex();
    }

    private void rebuildIndex() {
        entityById.clear();
        componentById.clear();
        resourceById.clear();
        nodeFlowIds.clear();
        flowById.clear();
        for (CodeEntity e : graph.entities) entityById.put(e.id, e);
        for (Component c : graph.components) componentById.put(c.id, c);
        for (Resource r : graph.resources) resourceById.put(r.id, r);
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
