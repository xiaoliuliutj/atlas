# 非 DB 资源写法清单：Redis / Kafka·MQ / HTTP·RPC / 入口（Java + Go，2026-12-26）

> 配套 `docs/2026-12-26-service-flow-contract.md`、`docs/2026-12-26-java-db-table-patterns.md`、`docs/2026-12-26-go-db-table-patterns.md`。
> 格式与 DB 表清单一致：每类资源列 Java / Go 常见写法 → 代码层锚点与归一化 → AI 声明匹配协议扩展。
> 原则不变：字面/显式声明优先；动态拼接不猜；解析不出进 unresolved。

## 一、Redis

### A. Java

- **Spring Data Redis**：`redisTemplate.opsForValue().set("k", v, 10, TimeUnit.MINUTES)`、`opsForHash().put/get`、`opsForList`、`opsForSet`、`opsForZSet`、`StringRedisTemplate`；`redisTemplate.expire("k", ...)`、`delete`
- **Spring Cache 注解**：`@Cacheable(cacheNames = "order", key = "#id")`、`@CachePut`、`@CacheEvict`；缓存后端是否 Redis 看 `RedisCacheManager`/`spring.cache.type=redis` 配置；key 模板由 cacheName + key 表达式拼
- **Redisson**：`redissonClient.getBucket("key")`、`getLock("lock:order")`（分布式锁 `RLock`）、`getMap/getList`、`getReadWriteLock`
- **Jedis / Lettuce**：`jedis.set("k", v)`、`jedis.expire`、`commands.set(...)`、`sync().get(...)`
- **Spring Data Redis Repository**：`@RedisHash("people")` 实体 + `CrudRepository`
- **封装层**：项目自定义 `RedisUtil`/`CacheService`（`redisUtil.set(KEY_PREFIX + id, v)`）；常量/枚举前缀解析，拼接 → unresolved
- **TTL 来源**：方法参数（`10, TimeUnit.MINUTES`）、`expire` 调用、配置文件（`@Value("${cache.ttl}")`）→ 记「配置值」

### B. Go

- **go-redis（v8/v9）**：`rdb.Set(ctx, "k", v, ttl)`、`rdb.Get`、`rdb.HSet/HGetAll`、`rdb.LPush/RPush/LRange`、`rdb.SAdd`、`rdb.ZAdd`、`rdb.XAdd`、`rdb.Expire`、`rdb.SetNX`、`rdb.Del`；`rdb.Pipelined(ctx, func(pipe redis.Pipeliner){...})`、`rdb.TxPipelined`
- **分布式锁**：`rdb.SetNX(ctx, "lock:order:"+id, token, ttl)` + Lua（`redis.NewScript(...).Run`）；`redsync.New(...)` 的 `Mutex.Lock`
- **其他客户端**：`rueidis`（`client.Do(ctx, client.B().Set().Key(...).Build())`）、`go-redis v6` 旧接口
- **封装层**：`internal/cache`、`pkg/redisx` 包一层；常量拼接、`fmt.Sprintf("order:%d", id)` → 模板或 unresolved
- **TTL 来源**：`Set` 第三参数、`Expire` 调用、配置（viper/yaml/env）
- **本地缓存区分**：`go-cache`、`ristretto`、`bigcache` 等内存缓存标 `local-cache`，不算 Redis

### C. Redis 归一化与匹配协议

- **key 模板化**：把变量段替换为占位符——`"order:" + id` → `order:{id}`；`fmt.Sprintf("order:%d", id)` → `order:{id}`；常量前缀解析后参与拼接
- **结构**：String / Hash / List / Set / ZSet / Stream（`XAdd`、Lua 脚本里的 Redis 命令也认）
- **一条 Redis 访问点记录**：`{ key, keyPattern, structure, ttl, server(配置值), operation, anchors }`
- **AI 声明匹配**：
  - 输入：`{ "kind": "redis", "key": "order:{id}", "structure": "hash" }`
  - 匹配：key 精确/模板一致（前缀 + 占位符结构一致）→ matched；只匹配到前缀常量 → 标 `derived`；代码里有但 AI 未声明 → extra；找不到 → missing
  - TTL 以代码/配置为准，AI 声明的 TTL 与代码不一致 → 标 `unverified` 附差异

## 二、Kafka / MQ

### A. Java

- **Spring Kafka 消费**：`@KafkaListener(topics = "order-created", groupId = "order-group")`、`topicPattern`、`@KafkaHandler`；`@KafkaListener(topics = "${app.topic}")` 占位符查配置
- **Spring Kafka 生产**：`kafkaTemplate.send("order-created", payload)`、`send(Message)`、`send(topic, key, value)`、`execute(...)`
- **手动消费**：`KafkaConsumer.poll`、`ConsumerRecord`、`@EnableKafka`
- **配置**：`spring.kafka.bootstrap-servers`、`spring.kafka.producer/consumer.*`（yaml/properties）、`containerFactory`
- **RocketMQ**：`@RocketMQMessageListener(topic = "...", consumerGroup = "...")`、`RocketMQTemplate.syncSend("topic:tag", msg)`、`asyncSend`、`sendOneWay`
- **RabbitMQ**：`@RabbitListener(queues = "q")`、`@RabbitListener(bindings = @QueueBinding(value = @Queue("q"), exchange = @Exchange("ex"), key = "rk"))`、`RabbitTemplate.convertAndSend(exchange, routingKey, msg)`
- **封装层**：`mqProducer.send(topic, msg)`、`MessagePublisher.publish(...)`；常量/配置解析，拼接 → unresolved

### B. Go

- **segmentio/kafka-go**：`kafka.NewReader(kafka.ReaderConfig{Brokers, GroupID, Topic})` + `ReadMessage/FetchMessage/CommitMessages`（消费入口）；`kafka.NewWriter(kafka.WriterConfig{Brokers, Topic})` + `WriteMessages`（生产）
- **IBM/sarama**：`sarama.NewSyncProducer/NewAsyncProducer` + `SendMessage(&sarama.ProducerMessage{Topic: "..."})`；`sarama.NewConsumerGroup(brokers, group, cfg)` + `Consume(ctx, []string{"topic"}, handler)`（handler 的 `ConsumeClaim` 是消费入口）；`sarama.NewConsumer` + `ConsumePartition`
- **confluent-kafka-go**：`kafka.NewProducer(&ConfigMap{"bootstrap.servers": ...})` + `Produce(&kafka.Message{TopicPartition: ...})`；`kafka.NewConsumer` + `SubscribeTopics([]string{"t"}, ...)`
- **apache/rocketmq-client-go**：`rocketmq.NewPushConsumer` + `Subscribe("topic", selector, callback)`；`producer.SendSync(ctx, &primitive.Message{Topic: "..."})`
- **amqp091-go（RabbitMQ）**：`ch.Publish("exchange", "routingKey", ...)`、`ch.Consume("queue", ...)`、`ch.QueueDeclare("queue", ...)`
- **任务队列**：`asynq`（`client.Enqueue(asynq.NewTask("task:type", ...))`、`mux.HandleFunc("task:type", h)`）、`machinery`（`server.RegisterTask("task", fn)`、`client.Delay("task", ...)`）
- **封装层**：`internal/mq`、`kafka.Producer` 包装；写 `.atlas/go-rules.yaml` 或进 unresolved

### C. Kafka / MQ 归一化与匹配协议

- **记录**：`{ topic, role: produce|consume|produce_consume, group, broker(配置值), producerAnchors[], consumerAnchors[], consumerEntry, config }`
- **topic 来源**：字面量、常量、配置占位符（`${app.topic}` / viper 的 key）→ 解析；拼接/格式化 → 模板（`order_{env}`）或 unresolved
- **消费入口**：`@KafkaListener` 方法 / `kafka.NewReader` 所在函数 / `Subscribe` 回调 / `mux.HandleFunc` 都要产出 entry 锚点
- **AI 声明匹配**：`{ "kind": "kafka", "topic": "order-created", "role": "produce" }` → matched/missing/extra 同表协议；生产锚点与消费入口必须分别对上；AI 提议的跨进程桥（Link kafka_produce → kafka_consume）由代码校验两端锚点 + topic 一致
- 同一 topic 多生产者/多消费者：合并 topic 项，分别保留 producer/consumer anchors 与入口

## 三、HTTP / RPC

### A. Java

- **服务端入口**：`@RestController/@Controller` + `@RequestMapping`（类级前缀）+ `@GetMapping/@PostMapping/@PutMapping/@DeleteMapping`；`@RequestBody/@RequestParam/@PathVariable`；路径拼接类级 + 方法级
- **HTTP 客户端**：`RestTemplate.getForObject/postForObject/exchange(...)`、`WebClient.create().get().uri("...").retrieve()`、`OkHttpClient` + `Request.Builder().url(...)`、`HttpClient.send(HttpRequest)`
- **Feign / OpenFeign**：`@FeignClient(name = "order-service", path = "/order")` + 接口方法 `@GetMapping("/{id}")` → 记 `rpc`/`http` 客户端目标（服务名 + 路径模板）
- **RPC**：Dubbo `@DubboService` / `@Service`（实现类）+ `@DubboReference` / `@Reference`（调用方）；Spring Cloud Gateway 路由配置（`spring.cloud.gateway.routes[].predicates`、`Path=...`）作为入口前缀信息给 AI
- **URL 来源**：常量、`@Value("${svc.url}")` 占位符 + 拼接 → 解析或模板；拼接带运行时变量 → unresolved

### B. Go

- **服务端入口**：gin（`r.GET/POST`、`r.Group("/api")`）、echo、chi（`r.Route("/api", ...)`）、fiber、`net/http`（`http.HandleFunc/Handle`、Go 1.22 `mux.Handle("GET /x", h)`）；kratos/goframe/go-zero 的路由注册
- **HTTP 客户端**：`http.Get("...")`、`http.NewRequest("POST", url, body)`、`http.Client{}.Do(req)`、`resty.R().Get(url)`；封装 client（`svcClient.CreateOrder(...)`）
- **RPC 客户端**：gRPC（`grpc.Dial(addr)` + `pb.NewXxxClient(conn)` + `client.Method(ctx, req)`）、kitex（`kitex.NewClient`）、go-zero zrpc、thrift、`net/rpc`（`rpc.Dial` + `client.Call("Service.Method", ...)`）
- **URL 来源**：常量、配置、`fmt.Sprintf("%s/api/order/%d", baseURL, id)` → 模板或 unresolved
- **入口前缀**：gin/echo 的 Group 前缀、goframe 的 `s.Group`、go-zero 的 `.api` DSL `@server(prefix: ...)` 都要拼进完整路由

### C. HTTP / RPC 匹配协议

- **记录**：入口 `{ method, path, handler, anchors }`；客户端调用 `{ kind: http|rpc, target, method?, pathPattern?, anchors }`
- **path 模板化**：`/order/{id}`、`/order/:id`、`/order/123` 归一为 `/order/{}`
- **AI 声明匹配**：`{ "kind": "http", "target": "stock-service", "method": "POST", "path": "/stock/lock" }` → 在锚点覆盖的客户端调用点里匹配 target + method + path 模板；入口声明的 method + path 在入口表里校验
- 服务间 HTTP/RPC 调用在 AI 框架里构成跨进程 Link 候选：AI 给两端（调用点 / 被调入口）锚点，代码校验存在性

## 四、定时任务与其他入口

### A. Java

- `@Scheduled(cron = "0 0 1 * * ?", fixedDelay = ..., fixedRate = ...)`、`@EnableScheduling`；cron 来自 `@Value`/配置 → 查配置
- XXL-JOB：`@XxlJob("orderTimeoutHandler")` + `XxlJobSpringExecutor`
- Quartz：`JobBuilder.newJob(MyJob.class)` + `CronScheduleBuilder.cronSchedule(...)` + `Scheduler.scheduleJob(job, trigger)`
- 其他：`TaskScheduler`、`ScheduledExecutorService`（候选入口，标低置信）

### B. Go

- **robfig/cron**：`cron.New()` + `c.AddFunc("*/5 * * * *", fn)` / `c.AddJob("@every 1h", job)`；`cron.New(cron.WithSeconds())`
- **gocron**：`s.Every(5).Minutes().Do(fn)`（v1）、`s.NewJob(gocron.DurationJob(...), gocron.NewTask(fn))`（v2）
- **xxl-job go executor**：`executor.RegTask("demoJobHandler", fn)`
- **任务队列 worker**：asynq / machinery 的 worker 入口（见 Kafka/MQ 一节）
- **内部调度封装**：`sched.Register("name", fn)`、goroutine 里的 `time.Ticker` + `for range ticker.C` → 候选入口（低置信），写进入口表供 AI 引用

### C. 入口匹配协议

- **入口记录**：`{ id, kind: http|mq|schedule|cli, title, anchor, serviceId, schedule?(cron 表达式 / 配置 key), group?, routePrefix? }`
- **AI 声明匹配**：AI 在 Group.entries 里引用的每个入口必须能在入口表里按 id 或锚点匹配；找不到 → refuted（不编造入口）
- 入口是业务流的起点，不做 matched/missing 的表级匹配，按锚点存在性校验

## 五、统一声明匹配协议（所有资源共用）

- 每种资源声明都由代码层在**锚点覆盖到的代码事实**里匹配：`matched`（精确/模板一致）、`missing`（AI 声明了但找不到）、`extra`（代码有但 AI 没声明）、`derived`（靠命名约定/前缀派生，带置信度）、`unresolved`（动态值/歧义）
- `missing` → 该 step 标 `unverified`，反馈给 AI 修订；`refuted`（资源在代码与配置/schema 都不存在）不得进入最终业务流
- 资源记录统一字段骨架：`{ kind, name(模板), operation/role, attributes, anchors[], evidence[] }`
- 资源匹配结果并入 `.atlas/facts/` 的对应 jsonl 或校验结果文件，供视图详情页取用

## 六、关联文档

- `docs/2026-12-26-service-flow-contract.md`
- `docs/2026-12-26-java-db-table-patterns.md`
- `docs/2026-12-26-go-db-table-patterns.md`
- `docs/2026-12-26-ai-contract.md`
- `docs/2026-12-26-implementation-plan.md`
