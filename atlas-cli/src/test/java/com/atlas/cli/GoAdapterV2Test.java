package com.atlas.cli;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * Go 适配器 v2 端到端夹具：
 * 1) 跨项目（go.mod replace）路由前缀解析 + 未解析前缀保留占位并进入 unresolved；
 * 2) 同包跨文件路由分组变量；handler 按同包作用域绑定（不绑到其他包同名函数）；
 * 3) xorm 适配器（Table/Get、Session.Insert、Table(&Model{}).Find、原生 SQL）；
 * 4) 自研订阅注册函数通过 AI rules 标注后枚举出消费入口；
 * 5) cron AddJob(变量 job) / AddFunc 按符号解析绑定到正确方法与同包函数。
 */
class GoAdapterV2Test {

    private static void write(Path root, String rel, String content) throws Exception {
        Path p = root.resolve(rel);
        Files.createDirectories(p.getParent());
        Files.writeString(p, content, StandardCharsets.UTF_8);
    }

    private static List<JsonNode> runAdapter(Path project) throws Exception {
        Path repo = Path.of("..").toAbsolutePath().normalize();
        Path adapter = repo.resolve("atlas-adapters/go/atlas-go.mjs");
        assumeTrue(Files.isRegularFile(adapter), "go adapter exists");
        assumeTrue(Files.isDirectory(repo.resolve("atlas-adapters/go/node_modules")), "go adapter deps installed");
        ProcessBuilder pb = new ProcessBuilder("node", adapter.toString());
        pb.directory(project.toFile());
        pb.environment().put("ATLAS_PROJECT", project.toString());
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
        int code = p.waitFor();
        assertEquals(0, code, "go adapter exits 0");
        return rows;
    }

    private static List<JsonNode> ofType(List<JsonNode> rows, String type) {
        List<JsonNode> out = new ArrayList<>();
        for (JsonNode r : rows) if (type.equals(r.path("type").asText())) out.add(r.path("data"));
        return out;
    }

    @Test
    void fourProblemsFixture(@TempDir Path tmp) throws Exception {
        Path shared = tmp.resolve("shared");
        write(shared, "go.mod", "module example.com/shared\n\ngo 1.22\n");
        write(shared, "routeprefix/prefix.go", "package routeprefix\n\nconst API = \"/api/v1\"\n");

        Path demo = tmp.resolve("demo");
        write(demo, "go.mod", """
                module example.com/demo

                go 1.22

                require (
                	example.com/shared v0.0.0
                	xorm.io/xorm v1.3.0
                	github.com/robfig/cron/v3 v3.0.1
                )

                replace example.com/shared => ../shared
                """);
        write(demo, "router/router.go", """
                package router

                import (
                	"github.com/gin-gonic/gin"
                	prefix "example.com/shared/routeprefix"
                )

                func Init(r *gin.Engine) {
                	api := r.Group(prefix.API)
                	api.GET("/orders", listOrders)
                	api.GET(prefix.MISSING+"/x", otherHandler)
                }

                func listOrders(c *gin.Context) {}
                func otherHandler(c *gin.Context) {}
                """);
        write(demo, "router/groupvar.go", """
                package router

                import "github.com/gin-gonic/gin"

                var orderGroup *gin.RouterGroup

                func InitOrder(r *gin.Engine) {
                	orderGroup = r.Group("/api/v2")
                }

                func listUsers(c *gin.Context) {}
                """);
        write(demo, "router/routes.go", """
                package router

                func Register() {
                	orderGroup.GET("/users", listUsers)
                }
                """);
        write(demo, "aaa/aaa.go", "package aaa\n\nfunc run() {}\nfunc listOrders() {}\n");
        write(demo, "other/other.go", "package other\n\nfunc listOrders() {}\nfunc run() {}\n");
        write(demo, "cmd/jobs/cron.go", """
                package jobs

                import "github.com/robfig/cron/v3"

                type CleanJob struct{}

                func (j *CleanJob) Run() { run() }

                var jobRunner *CleanJob

                func Start(c *cron.Cron) {
                	job := &CleanJob{}
                	c.AddJob("@hourly", job)
                	c.AddFunc("@every 5m", run)
                }

                func run() {}
                """);
        write(demo, "repo/xorm.go", """
                package repo

                import "xorm.io/xorm"

                type User struct {
                	Id   int64
                	Name string
                }

                func (User) TableName() string { return "t_user" }

                func GetUser(e *xorm.Engine, id int64) (*User, error) {
                	u := &User{}
                	_, err := e.Table("t_user").Where("id = ?", id).Get(u)
                	return u, err
                }

                func SaveUser(e *xorm.Engine, u *User) error {
                	s := e.NewSession()
                	defer s.Close()
                	_, err := s.Insert(u)
                	return err
                }

                func FindUsers(e *xorm.Engine) ([]User, error) {
                	var users []User
                	err := e.Table(&User{}).Where("name = ?", "x").Find(&users)
                	return users, err
                }

                func RawUsers(e *xorm.Engine) error {
                	var res []map[string]string
                	return e.SQL("select * from t_user where id = ?", 1).Find(&res)
                }
                """);
        write(demo, "consumer/consumer.go", """
                package consumer

                type Broker struct{}

                func (b *Broker) Register(topic string, fn func([]byte) error) error { return nil }

                func registerConsumers(b *Broker) {
                	b.Register("order.paid", onPaid)
                	b.Register("order.closed", handleClosed)
                }

                func onPaid(b []byte) error { return nil }
                func handleClosed(b []byte) error { return nil }
                """);
        write(demo, ".atlas/ai/annotations.json", """
                {"version":0,"provider":"file:test","rules":[
                  {"kind":"subscriptionRegistrar","symbol":"Broker.Register","reason":"custom broker registry"}
                ]}
                """);

        List<JsonNode> rows = runAdapter(demo);
        List<JsonNode> comps = ofType(rows, "component");
        List<JsonNode> unresolved = ofType(rows, "unresolved");

        // 1) 跨项目前缀：replace 指向的 shared 模块常量可解析
        JsonNode orders = comps.stream().filter(c -> "GET /api/v1/orders".equals(c.path("name").asText())).findFirst().orElse(null);
        assertNotNull(orders, "external module prefix resolved: " + comps.stream().map(c -> c.path("name").asText()).toList());
        assertEquals("go:func:router/router.go#listOrders", orders.path("attributes").path("handlerEntityId").asText());
        assertTrue(orders.path("attributes").path("pathResolved").asBoolean());

        // 未解析的外部常量保留占位并进入 unresolved
        JsonNode missing = comps.stream().filter(c -> c.path("name").asText().contains("prefix.MISSING")).findFirst().orElse(null);
        assertNotNull(missing, "unresolved prefix kept as placeholder");
        assertTrue(unresolved.stream().anyMatch(u -> "route_prefix".equals(u.path("kind").asText())
                && u.path("symbol").asText().contains("prefix.MISSING")), "route_prefix unresolved emitted: " + unresolved);

        // 2) 同包跨文件分组变量 + handler 同包绑定
        JsonNode users = comps.stream().filter(c -> "GET /api/v2/users".equals(c.path("name").asText())).findFirst().orElse(null);
        assertNotNull(users, "cross-file group variable prefix resolved");
        assertEquals("go:func:router/groupvar.go#listUsers", users.path("attributes").path("handlerEntityId").asText());
        JsonNode ordersBySameName = comps.stream().filter(c -> c.path("attributes").path("handlerEntityId").asText().equals("go:func:router/router.go#listOrders")).findFirst().orElse(null);
        assertNotNull(ordersBySameName, "listOrders bound to same-package handler, not aaa/other");

        // 3) xorm 适配器
        List<JsonNode> dbs = comps.stream().filter(c -> "db".equals(c.path("kind").asText())).toList();
        long xormDb = dbs.stream().filter(c -> c.path("attributes").path("tables").toString().contains("t_user")).count();
        assertTrue(xormDb >= 4, "xorm patterns produce db components: " + dbs);
        assertTrue(dbs.stream().anyMatch(c -> "xorm:sql".equals(c.path("attributes").path("sqlSource").asText())), "xorm raw SQL detected");

        // 4) 自研订阅注册规则 → 消费入口
        List<JsonNode> mq = comps.stream().filter(c -> "mq".equals(c.path("kind").asText())).toList();
        assertTrue(mq.stream().anyMatch(c -> "order.paid".equals(c.path("attributes").path("topic").asText())
                && c.path("implRefs").toString().contains("consumer/consumer.go#onPaid")), "consumer entry via rule: " + mq);
        assertTrue(mq.stream().anyMatch(c -> "order.closed".equals(c.path("attributes").path("topic").asText())
                && c.path("implRefs").toString().contains("handleClosed")));

        // 5) cron 绑定
        List<JsonNode> sched = comps.stream().filter(c -> "scheduler".equals(c.path("kind").asText())).toList();
        assertTrue(sched.stream().anyMatch(c -> "go:func:cmd/jobs/cron.go#CleanJob.Run".equals(c.path("attributes").path("handlerEntityId").asText())),
                "AddJob(var job) binds CleanJob.Run: " + sched);
        assertTrue(sched.stream().anyMatch(c -> "go:func:cmd/jobs/cron.go#run".equals(c.path("attributes").path("handlerEntityId").asText())),
                "AddFunc(run) binds same-package run: " + sched);
    }
}
