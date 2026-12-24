package com.atlas.lang.java;

import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Evidence;
import com.atlas.spi.model.FactBatch;
import com.atlas.spi.model.LayerRole;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * Java / Spring 的默认分层与流程角色规则（语言适配层专属，核心层不再感知）。
 * 注解 + 包路径 + 命名约定 -> layer / role / flowRole，带证据与置信度。
 */
public class JavaLayerProfile {

    private static final Set<String> SUPPORT_SEGMENTS = Set.of(
            ".util.", ".utils.", ".common.", ".config.", ".constant.", ".constants.", ".enums.",
            ".exception.", ".annotation.", ".aspect.", ".interceptor.", ".filter.", ".dto.",
            ".vo.", ".convert.", ".converter.", ".base.", ".handler.", ".security.", ".properties.",
            ".exceptions.", ".validator.", ".valid.");
    private static final Set<String> MAPPING_ANNOTATIONS = Set.of(
            "RequestMapping", "GetMapping", "PostMapping", "PutMapping", "DeleteMapping", "PatchMapping");
    private static final Set<String> MQ_LISTENER_ANNOTATIONS = Set.of(
            "RabbitListener", "KafkaListener", "RocketMQMessageListener", "JmsListener", "StreamListener");

    public void classify(FactBatch facts) {
        Map<String, CodeEntity> byId = new HashMap<>();
        for (CodeEntity e : facts.entities) byId.put(e.id, e);

        for (CodeEntity e : facts.entities) {
            if (!isJava(e)) continue;
            if (isTypeEntity(e)) classifyType(e);
        }
        for (CodeEntity e : facts.entities) {
            if (!isJava(e)) continue;
            if ("method".equals(e.kind) || "constructor".equals(e.kind)) {
                classifyMethod(e, byId.get(e.parentId));
                e.flowRole = isTrivialMethod(e) ? "trivial" : "callable";
            }
        }
        for (CodeEntity e : facts.entities) {
            if (!isJava(e) || e.flowRole != null) continue;
            e.flowRole = "method".equals(e.kind) || "constructor".equals(e.kind) ? "callable" : "type";
        }
    }

    private boolean isJava(CodeEntity e) {
        return e.lang == null || "java".equals(e.lang);
    }

    public static boolean isTrivialMethod(CodeEntity m) {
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

    private boolean isTypeEntity(CodeEntity e) {
        return "class".equals(e.kind) || "interface".equals(e.kind) || "enum".equals(e.kind) || "record".equals(e.kind);
    }

    private void classifyType(CodeEntity e) {
        Set<String> anns = annotationNames(e);
        String pkg = packageOf(e.qualifiedName).toLowerCase();
        String name = e.name == null ? "" : e.name;

        if (anns.contains("SpringBootApplication")) {
            assign(e, LayerRole.SUPPORT, "boot_application", 0.95, "annotation:SpringBootApplication");
        } else if (anns.contains("RestController") || anns.contains("Controller")) {
            assign(e, LayerRole.ENTRY, "http_controller", 0.95, anns.contains("RestController") ? "annotation:RestController" : "annotation:Controller");
        } else if (anns.contains("FeignClient")) {
            assign(e, LayerRole.INFRASTRUCTURE, "feign_client", 0.95, "annotation:FeignClient");
        } else if (anns.contains("Mapper")) {
            assign(e, LayerRole.INFRASTRUCTURE, "mapper", 0.95, "annotation:Mapper");
        } else if (anns.contains("Configuration") || anns.contains("Aspect") || anns.contains("ControllerAdvice")
                || anns.contains("RestControllerAdvice") || anns.contains("ConfigurationProperties")) {
            assign(e, LayerRole.SUPPORT, "config_or_aspect", 0.9, "annotation:framework_support");
        } else if (isSupportPackage(pkg)) {
            assign(e, LayerRole.SUPPORT, "support_package", 0.7, "package:" + shortPkg(pkg));
        } else if (pkg.contains(".controller") || pkg.contains(".web.") || pkg.endsWith(".web") || pkg.contains(".rest.")) {
            assign(e, LayerRole.ENTRY, "http_controller", 0.7, "package:" + shortPkg(pkg));
        } else if (pkg.contains(".feign")) {
            assign(e, LayerRole.INFRASTRUCTURE, "feign_client", 0.7, "package:" + shortPkg(pkg));
        } else if (pkg.contains(".mapper") || pkg.contains(".dao") || pkg.contains(".repository")) {
            assign(e, LayerRole.INFRASTRUCTURE, "mapper", 0.8, "package:" + shortPkg(pkg));
        } else if (pkg.contains(".domain")) {
            assign(e, LayerRole.DOMAIN, "domain_model", 0.6, "package:" + shortPkg(pkg));
        } else if (anns.contains("Service") || anns.contains("Component") || anns.contains("Repository")) {
            String role = (pkg.contains(".service") || name.endsWith("Service") || name.endsWith("ServiceImpl")
                    || name.endsWith("AppService") || name.endsWith("ApplicationService"))
                    ? "application_service" : "application_component";
            assign(e, LayerRole.APPLICATION, role, 0.85, "annotation:" + (anns.contains("Service") ? "Service" : "Component"));
        } else if (pkg.contains(".service") || pkg.contains(".manager")) {
            assign(e, LayerRole.APPLICATION, "application_service", 0.7, "package:" + shortPkg(pkg));
        } else if (name.endsWith("Controller")) {
            assign(e, LayerRole.ENTRY, "http_controller", 0.75, "name:*Controller");
        } else if (name.endsWith("ServiceImpl") || name.endsWith("Service") || name.endsWith("Manager")) {
            assign(e, LayerRole.APPLICATION, "application_service", 0.75, "name:*Service");
        } else if (name.endsWith("Mapper") || name.endsWith("Dao") || name.endsWith("Repository")) {
            assign(e, LayerRole.INFRASTRUCTURE, "mapper", 0.75, "name:*Mapper");
        } else if (name.endsWith("Util") || name.endsWith("Utils")) {
            assign(e, LayerRole.SUPPORT, "utility", 0.75, "name:*Util");
        } else {
            assign(e, LayerRole.UNCLASSIFIED, "unclassified", 0.3, "fallback:unclassified");
        }
    }

    private void classifyMethod(CodeEntity m, CodeEntity parent) {
        Set<String> anns = annotationNames(m);
        String pname = m.name == null ? "" : m.name;

        if (anns.contains("Scheduled")) {
            assign(m, LayerRole.ENTRY, "scheduler_handler", 0.95, "annotation:Scheduled");
            return;
        }
        for (String a : MQ_LISTENER_ANNOTATIONS) {
            if (anns.contains(a)) {
                assign(m, LayerRole.ENTRY, "mq_listener", 0.95, "annotation:" + a);
                return;
            }
        }
        if (parent == null) {
            assign(m, LayerRole.UNCLASSIFIED, "unclassified", 0.3, "fallback:no_parent");
            return;
        }
        String prole = parent.role == null ? "" : parent.role;
        boolean hasMapping = false;
        for (String a : MAPPING_ANNOTATIONS) {
            if (anns.contains(a)) {
                hasMapping = true;
                break;
            }
        }
        if ("http_controller".equals(prole)) {
            if (hasMapping) {
                assign(m, LayerRole.ENTRY, "http_handler", 0.95, "annotation:request_mapping");
            } else {
                assign(m, LayerRole.ENTRY, "controller_method", parent.confidence, "inherit:" + prole);
            }
            return;
        }
        if ("feign_client".equals(prole)) {
            assign(m, LayerRole.INFRASTRUCTURE, "feign_method", hasMapping ? 0.95 : 0.85,
                    hasMapping ? "annotation:request_mapping" : "inherit:feign_client");
            return;
        }
        if ("mapper".equals(prole)) {
            assign(m, LayerRole.INFRASTRUCTURE, "mapper_method", 0.95, "inherit:mapper");
            return;
        }
        if ("boot_application".equals(prole)) {
            assign(m, LayerRole.SUPPORT, "main_method", 0.95, "inherit:boot_application");
            return;
        }
        if ("constructor".equals(m.kind) || "main".equals(pname)) {
            assign(m, LayerRole.SUPPORT, "support_method", parent.confidence, "trivial");
            return;
        }
        assign(m, parent.layer, parent.role == null ? "method" : parent.role + "_method", parent.confidence,
                "inherit:" + prole);
    }

    private void assign(CodeEntity e, LayerRole layer, String role, double conf, String rule) {
        e.layer = layer;
        e.role = role;
        addEvidence(e, rule, conf, role);
    }

    private void addEvidence(CodeEntity e, String rule, double conf, String detail) {
        e.confidence = conf;
        int line = 0;
        String file = e.location;
        if (e.location != null) {
            int i = e.location.lastIndexOf(':');
            if (i > 0) {
                file = e.location.substring(0, i);
                try {
                    line = Integer.parseInt(e.location.substring(i + 1));
                } catch (Exception ignored) {
                }
            }
        }
        e.evidence.add(new Evidence(file, line, rule, detail));
    }

    private Set<String> annotationNames(CodeEntity e) {
        Set<String> set = new HashSet<>();
        if (e.annotations != null) {
            for (var a : e.annotations) if (a != null && a.name != null) set.add(a.name);
        }
        return set;
    }

    private boolean isSupportPackage(String pkg) {
        String p = "." + pkg + ".";
        for (String seg : SUPPORT_SEGMENTS) {
            if (p.contains(seg)) return true;
        }
        return pkg.endsWith(".util") || pkg.endsWith(".utils") || pkg.endsWith(".common")
                || pkg.endsWith(".config") || pkg.endsWith(".dto") || pkg.endsWith(".vo")
                || pkg.endsWith(".entity") && pkg.contains(".common");
    }

    private String packageOf(String qn) {
        if (qn == null || !qn.contains(".")) return "";
        return qn.substring(0, qn.lastIndexOf('.'));
    }

    private String shortPkg(String pkg) {
        return pkg.length() <= 40 ? pkg : pkg.substring(pkg.length() - 40);
    }
}
