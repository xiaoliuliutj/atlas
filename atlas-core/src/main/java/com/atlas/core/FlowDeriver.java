package com.atlas.core;

import com.atlas.spi.ProjectContext;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Evidence;
import com.atlas.spi.model.FactBatch;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.FrameworkResult;
import com.atlas.spi.model.LayerRole;
import com.atlas.spi.model.RawCall;
import com.atlas.spi.model.RawEdge;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 业务流推导（确定性代码实现）：入口组件 -> 首个 handler 方法 -> 沿 calls 遍历。
 * 规则：支撑/未分类层穿透不展示；通用组件折叠；止于资源写/外部组件；共享节点不复制（flowRefs 由查询层汇总）。
 */
public class FlowDeriver {

    public static class DeriveResult {
        public List<Flow> flows = new ArrayList<>();
        public List<RawEdge> derivedEdges = new ArrayList<>();
    }

    public DeriveResult derive(ProjectContext ctx, FactBatch facts, FrameworkResult fw) {
        DeriveResult result = new DeriveResult();
        Map<String, CodeEntity> entityById = new HashMap<>();
        for (CodeEntity e : facts.entities) entityById.put(e.id, e);

        Map<String, List<RawEdge>> outEdges = new HashMap<>();
        for (RawEdge e : facts.edges) {
            if ("calls".equals(e.kind)) {
                outEdges.computeIfAbsent(e.from, k -> new ArrayList<>()).add(e);
            }
        }

        Map<String, Component> fwCompById = new LinkedHashMap<>();
        Map<String, Component> compByMethod = new HashMap<>();
        Map<String, List<Component>> producersByMethod = new HashMap<>();
        List<Component> entries = new ArrayList<>();
        Set<String> entryIds = new LinkedHashSet<>(fw.entryComponentIds);
        for (Component c : fw.components) {
            fwCompById.put(c.id, c);
            if (entryIds.contains(c.id)) {
                entries.add(c);
                continue;
            }
            if ("rpc".equals(c.kind) || "db".equals(c.kind)) {
                for (String impl : c.implRefs) {
                    compByMethod.putIfAbsent(impl, c);
                }
            } else if ("mq".equals(c.kind) && "produce".equals(String.valueOf(c.attributes.get("direction")))) {
                for (String impl : c.implRefs) {
                    producersByMethod.computeIfAbsent(impl, k -> new ArrayList<>()).add(c);
                }
            }
        }

        Set<String> seenEdges = new HashSet<>();
        Map<String, Flow> flowByHandler = new HashMap<>();
        Map<String, String> entryIdByHandler = new HashMap<>();

        for (Component entry : entries) {
            String handlerId = str(entry.attributes.get("handlerEntityId"));
            if (handlerId == null && !entry.implRefs.isEmpty()) handlerId = entry.implRefs.get(0);
            CodeEntity handler = entityById.get(handlerId);
            if (handler == null) continue;
            entryIdByHandler.putIfAbsent(handlerId, entry.id);

            Flow existing = flowByHandler.get(handlerId);
            if (existing != null) {
                addUnique(existing.aliases, entry.name);
                if (!existing.entryIds.contains(entry.id)) existing.entryIds.add(entry.id);
                addDerivedEdge(result, seenEdges, entry.id, handlerId, "entry", 0.95, entry.evidence);
                continue;
            }

            Flow flow = new Flow();
            String trigger = entry.name; // e.g. "POST /system/user" or "MQ topic"
            flow.id = "f-" + hash8(entry.service + "|" + entry.kind + "|" + trigger + "|" + handlerId);
            flow.kind = kindOf(entry.kind);
            flow.trigger = trigger;
            flow.service = entry.service;
            flow.name = flowName(handler, trigger);
            flow.entryIds.add(entry.id);
            flow.businessNodes.add(handlerId);
            flow.evidence.add(new Evidence(locationFile(handler), locationLine(handler), "flow:entry", trigger));
            if (!entry.evidence.isEmpty()) flow.evidence.add(entry.evidence.get(0));

            addDerivedEdge(result, seenEdges, entry.id, handlerId, "entry", 0.95, entry.evidence);

            Set<String> visited = new HashSet<>();
            Set<String> addedComps = new HashSet<>();
            Deque<String> queue = new ArrayDeque<>();
            visited.add(handlerId);
            queue.add(handlerId);

            List<String> compChain = new ArrayList<>();
            while (!queue.isEmpty()) {
                String cur = queue.poll();
                CodeEntity curEntity = entityById.get(cur);
                if (curEntity == null) continue;

                // MQ producers attached to this method (from raw calls detected by framework adapter)
                List<Component> producers = producersByMethod.get(cur);
                if (producers != null) {
                    for (Component prod : producers) {
                        addComponent(flow, addedComps, prod, cur, result, seenEdges);
                    }
                }

                for (RawEdge edge : outEdges.getOrDefault(cur, Collections.emptyList())) {
                    CodeEntity target = entityById.get(edge.to);
                    if (target == null) continue;
                    Component mapped = compByMethod.get(edge.to);
                    if (mapped != null) {
                        addComponent(flow, addedComps, mapped, cur, result, seenEdges);
                        continue;
                    }
                    if (isTrivial(target)) continue;

                    LayerRole layer = target.layer == null ? LayerRole.UNCLASSIFIED : target.layer;
                    if (layer == LayerRole.APPLICATION || layer == LayerRole.DOMAIN) {
                        addUnique(flow.businessNodes, edge.to);
                        addDerivedEdge(result, seenEdges, cur, edge.to, "calls", edge.confidence, null);
                        if (visited.add(edge.to)) queue.add(edge.to);
                    } else if (layer == LayerRole.SUPPORT || layer == LayerRole.UNCLASSIFIED
                            || layer == LayerRole.INFRASTRUCTURE) {
                        // 穿透支撑层/基础设施辅助类，不展示，但继续找下游业务调用
                        if (visited.add(edge.to)) queue.add(edge.to);
                    }
                    // ENTRY 层（其它 controller 等）不进入当前流
                }
            }

            // domain + read/write from db components
            Map<String, Integer> tableWrites = new LinkedHashMap<>();
            Map<String, Integer> tableAll = new LinkedHashMap<>();
            boolean hasWrite = false;
            boolean hasComp = false;
            for (String cid : flow.collapsedComponents) {
                Component c = fwCompById.get(cid);
                if (c == null) continue;
                if ("db".equals(c.kind) || "mq".equals(c.kind)) hasComp = true;
                Object op = c.attributes.get("operation");
                boolean write = "write".equals(op) || "produce".equals(c.attributes.get("direction"))
                        || "write".equals(c.attributes.get("direction"));
                if (write) hasWrite = true;
                List<String> tables = stringList(c.attributes.get("tables"));
                for (String t : tables) {
                    tableAll.merge(t, 1, Integer::sum);
                    if (write) tableWrites.merge(t, 1, Integer::sum);
                }
            }
            String domain = topKey(tableWrites);
            if (domain == null) domain = topKey(tableAll);
            if (domain == null) domain = entry.service != null ? entry.service : "unknown";
            flow.domain = domain;
            flow.readWrite = hasWrite ? "write" : "read";
            flow.confidence = 0.8;

            flow.nodeIds.clear();
            flow.nodeIds.addAll(flow.entryIds);
            flow.nodeIds.addAll(flow.businessNodes);
            flow.nodeIds.addAll(flow.collapsedComponents);
            // dedupe preserving order
            flow.nodeIds = new ArrayList<>(new LinkedHashSet<>(flow.nodeIds));

            result.flows.add(flow);
            flowByHandler.put(handlerId, flow);
        }

        // 第二遍：跨服务映射（RPC 组件路径匹配目标服务 HTTP 入口 -> 子流引用）
        Map<String, List<Component>> endpointIndex = new HashMap<>();
        for (Component c : fw.components) {
            if (!"http_endpoint".equals(c.kind)) continue;
            String m = String.valueOf(c.attributes.getOrDefault("httpMethod", "ANY"));
            String p = normalizePath(str(c.attributes.get("path")));
            endpointIndex.computeIfAbsent(m + " " + p, k -> new ArrayList<>()).add(c);
            if (!"ANY".equals(m)) {
                endpointIndex.computeIfAbsent("ANY " + p, k -> new ArrayList<>()).add(c);
            }
        }
        Map<String, Flow> flowByEntryId = new HashMap<>();
        for (Flow f : result.flows) {
            for (String eid : f.entryIds) flowByEntryId.put(eid, f);
        }
        for (Component c : fw.components) {
            if (!"rpc".equals(c.kind)) continue;
            String m = String.valueOf(c.attributes.getOrDefault("httpMethod", "ANY"));
            String p = normalizePath(str(c.attributes.get("path")));
            List<String> targetFlowIds = new ArrayList<>();
            List<String> targetEntryIds = new ArrayList<>();
            // 直接目标（Go 外部适配器：RPC 客户端组件带 targetHandlerEntityId，指向目标 rpc 入口的 handler）
            String directHandler = str(c.attributes.get("targetHandlerEntityId"));
            if (directHandler != null) {
                Flow tf = flowByHandler.get(directHandler);
                if (tf != null) {
                    targetFlowIds.add(tf.id);
                    String eid = entryIdByHandler.get(directHandler);
                    if (eid != null) targetEntryIds.add(eid);
                }
            }
            if (targetFlowIds.isEmpty()) {
                if (p.isEmpty()) continue;
                String targetService = str(c.attributes.get("targetService"));
                List<Component> candidates = new ArrayList<>();
                candidates.addAll(endpointIndex.getOrDefault(m + " " + p, Collections.emptyList()));
                if (!"ANY".equals(m)) candidates.addAll(endpointIndex.getOrDefault("ANY " + p, Collections.emptyList()));
                for (Component ep : candidates) {
                    if (targetService != null && ep.service != null && !serviceMatches(targetService, ep.service)) {
                        continue;
                    }
                    Flow tf = flowByEntryId.get(ep.id);
                    if (tf != null) {
                        targetFlowIds.add(tf.id);
                        targetEntryIds.add(ep.id);
                    }
                }
            }
            if (!targetFlowIds.isEmpty()) {
                c.attributes.put("targetFlowIds", new ArrayList<>(new LinkedHashSet<>(targetFlowIds)));
                for (String eid : targetEntryIds) {
                    addDerivedEdge(result, seenEdges, c.id, eid, "routes_to", 0.7, c.evidence);
                }
                for (Flow f : result.flows) {
                    boolean usesComp = f.collapsedComponents.contains(c.id);
                    if (usesComp) {
                        for (String tid : targetFlowIds) addUnique(f.subflows, tid);
                    }
                }
            }
        }

        // 合并 derivedEdges 去重
        return result;
    }

    private void addComponent(Flow flow, Set<String> addedComps, Component comp, String fromMethod,
                              DeriveResult result, Set<String> seenEdges) {
        addUnique(flow.collapsedComponents, comp.id);
        if (addedComps.add(comp.id)) {
            addDerivedEdge(result, seenEdges, fromMethod, comp.id, "uses_component", comp.confidence, comp.evidence);
        }
    }

    private void addDerivedEdge(DeriveResult result, Set<String> seen, String from, String to, String kind,
                                double conf, List<Evidence> ev) {
        if (from == null || to == null) return;
        String key = from + "->" + to + ":" + kind;
        if (!seen.add(key)) return;
        RawEdge e = new RawEdge(from, to, kind, conf);
        if (ev != null && !ev.isEmpty()) {
            e.evidenceFile = ev.get(0).file;
            e.evidenceLine = ev.get(0).line;
            e.rule = ev.get(0).rule;
        }
        result.derivedEdges.add(e);
    }

    private String kindOf(String entryKind) {
        if (entryKind == null) return "http";
        return switch (entryKind) {
            case "http_endpoint" -> "http";
            case "mq_consumer", "mq" -> "mq";
            case "scheduler" -> "scheduler";
            default -> entryKind;
        };
    }

    private String flowName(CodeEntity handler, String trigger) {
        String doc = handler.doc;
        if (doc == null || doc.isBlank()) {
            for (String annName : List.of("Operation", "ApiOperation")) {
                com.atlas.spi.model.AnnotationInfo ann = handler.annotation(annName);
                if (ann == null) continue;
                String s = ann.attr("summary");
                if (s == null || s.isBlank()) s = ann.attr("value");
                if (s != null && !s.isBlank()) {
                    doc = s;
                    break;
                }
            }
        }
        if (doc != null && !doc.isBlank()) {
            String d = doc.trim().replaceAll("\\s+", " ");
            if (d.length() > 40) d = d.substring(0, 40);
            return d;
        }
        return trigger;
    }

    private boolean isTrivial(CodeEntity m) {
        if (!"method".equals(m.kind) && !"function".equals(m.kind)) return true;
        String n = m.name == null ? "" : m.name;
        if (n.startsWith("lambda$") || n.equals("<init>") || n.equals("toString") || n.equals("equals")
                || n.equals("hashCode") || n.equals("main")) return true;
        boolean business = m.layer == LayerRole.APPLICATION || m.layer == LayerRole.INFRASTRUCTURE;
        if (!business) {
            if ((n.startsWith("get") || n.startsWith("is")) && m.arity == 0) return true;
            if (n.startsWith("set") && m.arity == 1) return true;
        }
        return false;
    }

    private String topKey(Map<String, Integer> map) {
        String best = null;
        int max = 0;
        for (Map.Entry<String, Integer> e : map.entrySet()) {
            if (e.getValue() > max) {
                max = e.getValue();
                best = e.getKey();
            }
        }
        return best;
    }

    private List<String> stringList(Object o) {
        List<String> out = new ArrayList<>();
        if (o instanceof Collection<?> c) {
            for (Object x : c) if (x != null) out.add(String.valueOf(x));
        } else if (o instanceof String s && !s.isBlank()) {
            out.add(s);
        }
        return out;
    }

    private String str(Object o) {
        return o == null ? null : String.valueOf(o);
    }

    private void addUnique(List<String> list, String v) {
        if (v != null && !list.contains(v)) list.add(v);
    }

    private boolean serviceMatches(String target, String service) {
        if (target == null || service == null) return true;
        String a = target.toLowerCase();
        String b = service.toLowerCase();
        if (a.equals(b) || b.contains(a) || a.contains(b)) return true;
        String sa = a.contains("-") ? a.substring(a.lastIndexOf('-') + 1) : a;
        String sb = b.contains("-") ? b.substring(b.lastIndexOf('-') + 1) : b;
        return !sa.isEmpty() && sa.equals(sb);
    }

    private String normalizePath(String p) {
        if (p == null) return "";
        String s = p.trim();
        int q = s.indexOf('?');
        if (q >= 0) s = s.substring(0, q);
        if (!s.startsWith("/")) s = "/" + s;
        s = s.replaceAll("/{2,}", "/");
        if (s.length() > 1 && s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s;
    }

    private String locationFile(CodeEntity e) {
        if (e.location == null) return null;
        int i = e.location.lastIndexOf(':');
        return i > 0 ? e.location.substring(0, i) : e.location;
    }

    private int locationLine(CodeEntity e) {
        if (e.location == null) return 0;
        int i = e.location.lastIndexOf(':');
        if (i > 0) {
            try {
                return Integer.parseInt(e.location.substring(i + 1));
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
}
