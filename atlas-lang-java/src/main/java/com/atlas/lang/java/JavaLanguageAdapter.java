package com.atlas.lang.java;

import com.atlas.spi.LanguageAdapter;
import com.atlas.spi.ProjectContext;
import com.atlas.spi.model.AnnotationInfo;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.FactBatch;
import com.atlas.spi.model.FileFact;
import com.atlas.spi.model.RawCall;
import com.atlas.spi.model.RawEdge;
import com.github.javaparser.JavaParser;
import com.github.javaparser.ParseResult;
import com.github.javaparser.ParserConfiguration;
import com.github.javaparser.ast.CompilationUnit;
import com.github.javaparser.ast.ImportDeclaration;
import com.github.javaparser.ast.Node;
import com.github.javaparser.ast.body.BodyDeclaration;
import com.github.javaparser.ast.body.ClassOrInterfaceDeclaration;
import com.github.javaparser.ast.body.ConstructorDeclaration;
import com.github.javaparser.ast.body.FieldDeclaration;
import com.github.javaparser.ast.body.MethodDeclaration;
import com.github.javaparser.ast.body.Parameter;
import com.github.javaparser.ast.body.TypeDeclaration;
import com.github.javaparser.ast.body.VariableDeclarator;
import com.github.javaparser.ast.expr.AnnotationExpr;
import com.github.javaparser.ast.expr.ArrayInitializerExpr;
import com.github.javaparser.ast.expr.Expression;
import com.github.javaparser.ast.expr.FieldAccessExpr;
import com.github.javaparser.ast.expr.MethodCallExpr;
import com.github.javaparser.ast.expr.NameExpr;
import com.github.javaparser.ast.expr.NormalAnnotationExpr;
import com.github.javaparser.ast.expr.ObjectCreationExpr;
import com.github.javaparser.ast.expr.SingleMemberAnnotationExpr;
import com.github.javaparser.ast.expr.StringLiteralExpr;
import com.github.javaparser.ast.expr.ThisExpr;
import com.github.javaparser.ast.expr.VariableDeclarationExpr;
import com.github.javaparser.ast.stmt.BlockStmt;
import com.github.javaparser.ast.nodeTypes.NodeWithJavadoc;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

import javax.xml.parsers.DocumentBuilderFactory;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * Java 语言适配器（JavaParser）：产出统一事实 schema（类/方法实体、调用/继承边、原始调用、注解、Javadoc）。
 * 调用解析采用源码级启发式（字段类型 / 局部变量 / 接口 -> 实现类），不需要项目先编译。
 */
public class JavaLanguageAdapter implements LanguageAdapter {

    private static final Set<String> SKIP_DIRS = Set.of("target", "build", "node_modules", ".git", ".atlas", "generated");

    @Override
    public String id() {
        return "java";
    }

    @Override
    public boolean detect(ProjectContext ctx) {
        for (Path p : ctx.files) {
            if (p.getFileName().toString().endsWith(".java")) return true;
        }
        return false;
    }

    @Override
    public void classify(ProjectContext ctx, FactBatch facts) {
        new JavaLayerProfile().classify(facts);
    }

    @Override
    public Map<String, String> capabilities() {
        Map<String, String> m = new LinkedHashMap<>();
        m.put("callGraph", "heuristic-source-level");
        m.put("typeResolve", "source-only");
        return m;
    }

    private static class ParsedFile {
        Path path;
        String rel;
        CompilationUnit cu;
        String module;
    }

    private static class TypeInfo {
        TypeDeclaration<?> decl;
        String classId;
        String simpleName;
        String qualifiedName;
        String module;
        String rel;
        CompilationUnit cu;
        Map<String, String> fields = new LinkedHashMap<>();
        boolean isInterface;
        CodeEntity entity;
        ParsedFile pf;
    }

    private static class MethodAst {
        MethodDeclaration decl;
        CodeEntity entity;
        TypeInfo typeInfo;
        ParsedFile pf;
    }

    private static class Target {
        TypeInfo type;
        double confidence;

        Target(TypeInfo type, double confidence) {
            this.type = type;
            this.confidence = confidence;
        }
    }

    @Override
    public FactBatch parse(ProjectContext ctx) {
        FactBatch batch = new FactBatch();
        Map<Path, String> moduleByDir = discoverModules(ctx);

        ParserConfiguration pc = new ParserConfiguration();
        pc.setLanguageLevel(ParserConfiguration.LanguageLevel.JAVA_17);
        pc.setAttributeComments(true);
        JavaParser parser = new JavaParser(pc);

        List<ParsedFile> parsed = new ArrayList<>();
        for (Path p : ctx.files) {
            if (!p.getFileName().toString().endsWith(".java")) continue;
            String rel = ctx.relative(p);
            if (hasSkippedSegment(ctx, p)) continue;
            String module = moduleOf(ctx, p, moduleByDir);
            try {
                ParseResult<CompilationUnit> pr = parser.parse(p);
                if (!pr.isSuccessful() || pr.getResult().isEmpty()) {
                    batch.files.add(new FileFact(rel, "java", false, "parse error"));
                    continue;
                }
                ParsedFile pf = new ParsedFile();
                pf.path = p;
                pf.rel = rel;
                pf.cu = pr.getResult().get();
                pf.module = module;
                parsed.add(pf);
                batch.files.add(new FileFact(rel, "java", true, null));
            } catch (Exception e) {
                batch.files.add(new FileFact(rel, "java", false, e.getClass().getSimpleName()));
            }
        }

        Map<String, TypeInfo> typesByQualified = new LinkedHashMap<>();
        Map<String, List<TypeInfo>> typesBySimple = new HashMap<>();
        Map<String, Map<String, List<CodeEntity>>> methodsByClass = new HashMap<>();
        Map<String, List<TypeInfo>> implsByInterface = new HashMap<>();
        Map<String, TypeInfo> classIdToType = new HashMap<>();
        Map<String, MethodAst> methodAstById = new LinkedHashMap<>();
        Set<String> usedIds = new HashSet<>();

        // 1) 收集类型与方法实体
        for (ParsedFile pf : parsed) {
            String pkg = pf.cu.getPackageDeclaration().map(pd -> pd.getNameAsString()).orElse("");
            for (TypeDeclaration<?> td : pf.cu.getTypes()) {
                String simple = td.getNameAsString();
                String qn = pkg.isEmpty() ? simple : pkg + "." + simple;
                String classId = "class:" + qn;
                TypeInfo ti = new TypeInfo();
                ti.decl = td;
                ti.classId = classId;
                ti.simpleName = simple;
                ti.qualifiedName = qn;
                ti.module = pf.module;
                ti.rel = pf.rel;
                ti.cu = pf.cu;
                ti.pf = pf;
                ti.fields = collectFields(td);
                collectStringConstants(td, simple, qn, batch.constants);
                ti.isInterface = td instanceof ClassOrInterfaceDeclaration cid && cid.isInterface();

                CodeEntity ce = new CodeEntity();
                ce.id = classId;
                ce.kind = kindOfType(td);
                ce.name = simple;
                ce.qualifiedName = qn;
                ce.service = pf.module;
                ce.module = pf.module;
                ce.lang = "java";
                ce.location = pf.rel + ":" + line(td);
                ce.annotations = annotations(td);
                ce.doc = javadocOf(td);
                ce.superTypes = superTypeTexts(td);
                ti.entity = ce;
                batch.entities.add(ce);
                batch.services.add(pf.module);
                typesByQualified.put(qn, ti);
                typesBySimple.computeIfAbsent(simple, k -> new ArrayList<>()).add(ti);
                classIdToType.put(classId, ti);

                for (BodyDeclaration<?> member : td.getMembers()) {
                    if (member instanceof MethodDeclaration md) {
                        CodeEntity me = new CodeEntity();
                        me.kind = "method";
                        me.name = md.getNameAsString();
                        me.qualifiedName = qn + "." + me.name;
                        me.parentId = classId;
                        me.service = pf.module;
                        me.module = pf.module;
                        me.lang = "java";
                        me.location = pf.rel + ":" + line(md);
                        me.annotations = annotations(md);
                        me.doc = javadocOf(md);
                        me.arity = md.getParameters().size();
                        me.returnType = simpleType(md.getType().asString());
                        me.id = uniqueMethodId(usedIds, classId, me.name, me.arity);
                        batch.entities.add(me);
                        methodsByClass.computeIfAbsent(classId, k -> new HashMap<>())
                                .computeIfAbsent(me.name, k -> new ArrayList<>()).add(me);
                        RawEdge contains = new RawEdge(classId, me.id, "contains", 1.0);
                        contains.evidenceFile = pf.rel;
                        contains.evidenceLine = line(md);
                        batch.edges.add(contains);
                        MethodAst ma = new MethodAst();
                        ma.decl = md;
                        ma.entity = me;
                        ma.typeInfo = ti;
                        ma.pf = pf;
                        methodAstById.put(me.id, ma);
                    } else if (member instanceof ConstructorDeclaration cd) {
                        CodeEntity me = new CodeEntity();
                        me.kind = "constructor";
                        me.name = "<init>";
                        me.qualifiedName = qn + ".<init>";
                        me.parentId = classId;
                        me.service = pf.module;
                        me.module = pf.module;
                        me.lang = "java";
                        me.location = pf.rel + ":" + line(cd);
                        me.annotations = annotations(cd);
                        me.arity = cd.getParameters().size();
                        me.id = uniqueMethodId(usedIds, classId, "<init>", me.arity);
                        batch.entities.add(me);
                    }
                }
            }
        }

        // 2) 继承 / 实现边 + 实现类索引
        for (TypeInfo ti : typesByQualified.values()) {
            if (!(ti.decl instanceof ClassOrInterfaceDeclaration cid)) continue;
            for (var ext : cid.getExtendedTypes()) {
                TypeInfo target = resolveType(simpleType(ext.getNameAsString()), ti, typesBySimple);
                if (target != null && !target.classId.equals(ti.classId)) {
                    RawEdge e = new RawEdge(ti.classId, target.classId, "extends", 0.9);
                    e.evidenceFile = ti.rel;
                    e.evidenceLine = line(ext);
                    batch.edges.add(e);
                }
            }
            for (var imp : cid.getImplementedTypes()) {
                TypeInfo target = resolveType(simpleType(imp.getNameAsString()), ti, typesBySimple);
                if (target != null) {
                    if (target.isInterface) {
                        implsByInterface.computeIfAbsent(target.qualifiedName, k -> new ArrayList<>()).add(ti);
                    }
                    RawEdge e = new RawEdge(ti.classId, target.classId, "implements", 0.9);
                    e.evidenceFile = ti.rel;
                    e.evidenceLine = line(imp);
                    batch.edges.add(e);
                }
            }
        }

        // 3) 方法调用解析（启发式）
        for (MethodAst ma : methodAstById.values()) {
            MethodDeclaration md = ma.decl;
            Map<String, String> locals = new LinkedHashMap<>();
            for (Parameter p : md.getParameters()) {
                locals.put(p.getNameAsString(), simpleType(p.getType().asString()));
            }
            if (!md.getBody().isPresent()) continue;
            BlockStmt body = md.getBody().get();
            for (VariableDeclarationExpr vde : body.findAll(VariableDeclarationExpr.class)) {
                for (VariableDeclarator vd : vde.getVariables()) {
                    locals.put(vd.getNameAsString(), simpleType(vd.getType().asString()));
                }
            }
            for (MethodCallExpr call : body.findAll(MethodCallExpr.class)) {
                RawCall rc = new RawCall();
                rc.fromMethodId = ma.entity.id;
                rc.scope = call.getScope().map(Object::toString).orElse("");
                rc.name = call.getNameAsString();
                rc.location = ma.pf.rel + ":" + line(call);
                rc.service = ma.pf.module;
                for (Expression arg : call.getArguments()) {
                    if (arg instanceof StringLiteralExpr sl) rc.args.add(sl.asString());
                    else rc.args.add(arg.toString());
                }
                batch.calls.add(rc);

                Target target = resolveCallScope(call, ma, locals, 0, typesBySimple, methodsByClass);
                if (target == null || target.type == null) continue;
                int arity = call.getArguments().size();
                List<CodeEntity> targets = new ArrayList<>();
                if (target.type.isInterface) {
                    List<TypeInfo> impls = implsByInterface.getOrDefault(target.type.qualifiedName, Collections.emptyList());
                    for (TypeInfo impl : impls) {
                        targets.addAll(findMethods(methodsByClass, impl.classId, call.getNameAsString(), arity));
                    }
                }
                if (targets.isEmpty()) {
                    targets = findMethods(methodsByClass, target.type.classId, call.getNameAsString(), arity);
                }
                for (CodeEntity te : targets) {
                    RawEdge e = new RawEdge(ma.entity.id, te.id, "calls", target.confidence);
                    e.evidenceFile = ma.pf.rel;
                    e.evidenceLine = line(call);
                    e.rule = "call:resolve";
                    batch.edges.add(e);
                }
            }
        }

        return batch;
    }

    private Target resolveCallScope(MethodCallExpr call, MethodAst ma, Map<String, String> locals, int depth,
                                    Map<String, List<TypeInfo>> typesBySimple,
                                    Map<String, Map<String, List<CodeEntity>>> methodsByClass) {
        Expression scope = call.getScope().orElse(null);
        if (scope == null || scope instanceof ThisExpr) {
            return new Target(ma.typeInfo, 0.85);
        }
        if (scope instanceof NameExpr ne) {
            String n = ne.getNameAsString();
            if ("this".equals(n)) return new Target(ma.typeInfo, 0.85);
            if (locals.containsKey(n)) {
                TypeInfo t = resolveType(locals.get(n), ma.typeInfo, typesBySimple);
                if (t != null) return new Target(t, 0.85);
            }
            if (ma.typeInfo.fields.containsKey(n)) {
                TypeInfo t = resolveType(ma.typeInfo.fields.get(n), ma.typeInfo, typesBySimple);
                if (t != null) return new Target(t, 0.85);
            }
            TypeInfo staticType = resolveType(n, ma.typeInfo, typesBySimple);
            if (staticType != null) return new Target(staticType, 0.75);
            return null;
        }
        if (scope instanceof ObjectCreationExpr oce) {
            TypeInfo t = resolveType(simpleType(oce.getType().asString()), ma.typeInfo, typesBySimple);
            return t == null ? null : new Target(t, 0.85);
        }
        if (scope instanceof FieldAccessExpr fae) {
            if (fae.getScope() instanceof ThisExpr) {
                String n = fae.getNameAsString();
                if (ma.typeInfo.fields.containsKey(n)) {
                    TypeInfo t = resolveType(ma.typeInfo.fields.get(n), ma.typeInfo, typesBySimple);
                    if (t != null) return new Target(t, 0.85);
                }
            }
            return null;
        }
        if (scope instanceof MethodCallExpr inner) {
            if (depth >= 1) return null;
            Target innerRes = resolveCallScope(inner, ma, locals, depth + 1, typesBySimple, methodsByClass);
            if (innerRes == null || innerRes.type == null) return null;
            List<CodeEntity> innerMethods = findMethods(methodsByClass, innerRes.type.classId,
                    inner.getNameAsString(), inner.getArguments().size());
            for (CodeEntity m : innerMethods) {
                if (m.returnType != null && !m.returnType.equals("void")) {
                    TypeInfo rt = resolveType(m.returnType, innerRes.type, typesBySimple);
                    if (rt != null) return new Target(rt, 0.6);
                }
            }
            return null;
        }
        return null;
    }

    private List<CodeEntity> findMethods(Map<String, Map<String, List<CodeEntity>>> methodsByClass,
                                         String classId, String name, int arity) {
        Map<String, List<CodeEntity>> byName = methodsByClass.get(classId);
        if (byName == null) return Collections.emptyList();
        List<CodeEntity> all = byName.getOrDefault(name, Collections.emptyList());
        if (all.isEmpty()) return Collections.emptyList();
        List<CodeEntity> exact = new ArrayList<>();
        for (CodeEntity m : all) if (m.arity == arity) exact.add(m);
        return exact.isEmpty() ? all : exact;
    }

    private TypeInfo resolveType(String simple, TypeInfo context, Map<String, List<TypeInfo>> typesBySimple) {
        if (simple == null || simple.isBlank()) return null;
        String s = simpleType(simple);
        List<TypeInfo> list = typesBySimple.get(s);
        if (list == null && context != null) {
            // 尝试同包或 import 常见情况：按全名尾部匹配
            int dot = simple.lastIndexOf('.');
            if (dot > 0) list = typesBySimple.get(simple.substring(dot + 1));
        }
        if (list == null || list.isEmpty()) return null;
        if (list.size() == 1) return list.get(0);
        if (context != null) {
            for (TypeInfo t : list) if (t.module != null && t.module.equals(context.module)) return t;
            for (TypeInfo t : list) if (t.qualifiedName.contains(".same.")) return t;
        }
        return list.get(0);
    }

    private String uniqueMethodId(Set<String> used, String classId, String name, int arity) {
        String base = classId + "#" + name + "/" + arity;
        if (used.add(base)) return base;
        int k = 2;
        while (!used.add(base + "~" + k)) k++;
        return base + "~" + k;
    }

    private String kindOfType(TypeDeclaration<?> td) {
        if (td instanceof ClassOrInterfaceDeclaration cid && cid.isInterface()) return "interface";
        if (td.isEnumDeclaration()) return "enum";
        if (td.isRecordDeclaration()) return "record";
        return "class";
    }

    /** 父类/接口的声明文本（含泛型实参，如 BaseMapperPlus<SysUser, SysUserVo>），供框架适配器解析实体表名 */
    private List<String> superTypeTexts(TypeDeclaration<?> td) {
        List<String> out = new ArrayList<>();
        if (td instanceof ClassOrInterfaceDeclaration cid) {
            for (var t : cid.getExtendedTypes()) out.add(t.toString());
            for (var t : cid.getImplementedTypes()) out.add(t.toString());
        } else if (td instanceof com.github.javaparser.ast.body.RecordDeclaration rd) {
            for (var t : rd.getImplementedTypes()) out.add(t.toString());
        }
        return out;
    }

    private List<AnnotationInfo> annotations(Node node) {
        List<AnnotationInfo> out = new ArrayList<>();
        if (!(node instanceof com.github.javaparser.ast.nodeTypes.NodeWithAnnotations<?> na)) return out;
        for (AnnotationExpr ae : na.getAnnotations()) {
            String full = ae.getNameAsString();
            String simple = full.contains(".") ? full.substring(full.lastIndexOf('.') + 1) : full;
            AnnotationInfo ai = new AnnotationInfo(simple);
            if (ae instanceof SingleMemberAnnotationExpr sm) {
                ai.attrs.put("value", exprText(sm.getMemberValue()));
            } else if (ae instanceof NormalAnnotationExpr nae) {
                nae.getPairs().forEach(p -> ai.attrs.put(p.getNameAsString(), exprText(p.getValue())));
            }
            out.add(ai);
        }
        return out;
    }

    private String exprText(Expression e) {
        if (e instanceof StringLiteralExpr sl) return sl.asString();
        if (e instanceof ArrayInitializerExpr arr) {
            StringBuilder sb = new StringBuilder();
            for (Expression v : arr.getValues()) {
                if (sb.length() > 0) sb.append(',');
                sb.append(exprText(v));
            }
            return sb.toString();
        }
        String s = e.toString();
        if (s.length() >= 2 && s.startsWith("\"") && s.endsWith("\"")) return s.substring(1, s.length() - 1);
        return s;
    }

    private String javadocOf(Node node) {
        if (!(node instanceof NodeWithJavadoc<?> nwj)) return null;
        Optional<?> opt = nwj.getJavadocComment();
        if (opt == null || opt.isEmpty()) return null;
        String content = opt.get().toString();
        // JavadocComment.toString() contains /** ... */; use getContent via reflection-free cast
        if (opt.get() instanceof com.github.javaparser.ast.comments.JavadocComment jd) {
            content = jd.getContent();
        }
        for (String line : content.split("\\r?\\n")) {
            String s = line.trim();
            while (s.startsWith("*")) s = s.substring(1).trim();
            if (s.isEmpty() || s.startsWith("@")) continue;
            return s;
        }
        return null;
    }

    private Map<String, String> collectFields(TypeDeclaration<?> td) {
        Map<String, String> fields = new LinkedHashMap<>();
        for (BodyDeclaration<?> member : td.getMembers()) {
            if (member instanceof FieldDeclaration fd) {
                for (VariableDeclarator v : fd.getVariables()) {
                    fields.put(v.getNameAsString(), simpleType(v.getType().asString()));
                }
            }
        }
        return fields;
    }

    private void collectStringConstants(TypeDeclaration<?> td, String simple, String qn, Map<String, String> constants) {
        for (BodyDeclaration<?> member : td.getMembers()) {
            if (!(member instanceof FieldDeclaration fd)) continue;
            for (VariableDeclarator v : fd.getVariables()) {
                if (v.getInitializer().isPresent() && v.getInitializer().get() instanceof StringLiteralExpr sl) {
                    String val = sl.asString();
                    constants.put(simple + "." + v.getNameAsString(), val);
                    constants.put(qn + "." + v.getNameAsString(), val);
                }
            }
        }
    }

    private String simpleType(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        int lt = s.indexOf('<');
        if (lt >= 0) s = s.substring(0, lt);
        s = s.replace("[]", "").trim();
        int dot = s.lastIndexOf('.');
        if (dot >= 0) s = s.substring(dot + 1);
        return s.trim();
    }

    private int line(Node n) {
        return n.getBegin().map(p -> p.line).orElse(0);
    }

    private boolean hasSkippedSegment(ProjectContext ctx, Path p) {
        String rel = ctx.relative(p);
        for (String seg : rel.split("/")) {
            if (SKIP_DIRS.contains(seg)) return true;
        }
        return false;
    }

    private String moduleOf(ProjectContext ctx, Path file, Map<Path, String> moduleByDir) {
        Path cur = file.getParent();
        while (cur != null) {
            String art = moduleByDir.get(cur);
            if (art != null) return art;
            if (cur.equals(ctx.root)) break;
            cur = cur.getParent();
        }
        if (ctx.config.project != null && ctx.config.project.name != null && !ctx.config.project.name.isBlank()) {
            return ctx.config.project.name;
        }
        return ctx.root.getFileName() == null ? "project" : ctx.root.getFileName().toString();
    }

    private Map<Path, String> discoverModules(ProjectContext ctx) {
        Map<Path, String> map = new LinkedHashMap<>();
        for (Path p : ctx.files) {
            if (!"pom.xml".equals(p.getFileName().toString())) continue;
            String art = readPomArtifactId(p);
            if (art != null && !art.isBlank()) map.put(p.getParent(), art);
        }
        return map;
    }

    private String readPomArtifactId(Path pom) {
        try {
            DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();
            dbf.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            Document doc = dbf.newDocumentBuilder().parse(pom.toFile());
            Element root = doc.getDocumentElement();
            NodeList children = root.getChildNodes();
            for (int i = 0; i < children.getLength(); i++) {
                org.w3c.dom.Node n = children.item(i);
                if (n.getNodeType() == org.w3c.dom.Node.ELEMENT_NODE && "artifactId".equals(n.getNodeName())) {
                    return n.getTextContent().trim();
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }
}
