/**
 * 消息适配器：kafka-go / sarama / rocketmq / pulsar / 项目内封装（按类型来源 import path 匹配）
 */
const IMPORT_RE = /(segmentio\/kafka-go|IBM\/sarama|Shopify\/sarama|apache\/rocketmq|pulsar|confluent-kafka-go|twmb\/franz-go|nsq|rabbitmq|amqp)|(^|\/)pkg\/(kafka|mq|rocketmq)(\/|$)|(^|\/)kafka(\/|$)/i

const PRODUCE = new Set([
  'WriteMessages', 'SendMessage', 'SendMessages', 'SendMessageSync', 'Produce', 'Send', 'SendSync',
  'SendAsync', 'Publish', 'Push', 'ProduceSync', 'ProduceAsync', 'Enqueue', 'SyncSend',
  'SendSyncMsg', 'SendAsyncMsg', 'SendAsyncMessage', 'SyncSendMessage',
])
const CONSUME = new Set([
  'ReadMessage', 'ReadMessageContext', 'ReadBatch', 'FetchMessage', 'SubscribeTopics', 'Subscribe',
  'SubscribeTopic', 'Consume', 'ConsumeClaim', 'ConsumeMessage', 'ConsumeTopic', 'Poll', 'PollFetches',
  'Receive', 'ReceiveMessage', 'Listen', 'ConsumeMessageBatch', 'Pull',
])
const SETUP_FIELDS = new Set([
  'NewReader', 'NewWriter', 'NewConsumer', 'NewProducer', 'NewSyncProducer', 'NewAsyncProducer',
  'NewConsumerGroup', 'NewPushConsumer', 'NewClient',
])
const ADMIN_FIELDS = new Set(['CreateTopic', 'CreateTopics', 'SetWriter', 'SetProducer', 'CreatePartitions', 'Close'])

function collectTopicsFromArg(arg, out = [], depth = 0) {
  if (!arg || depth > 4) return out
  if (arg.kind === 'string') {
    if (arg.value) out.push(arg)
    return out
  }
  if (arg.kind === 'composite') {
    for (const key of ['Topic', 'Topics', 'topic', 'topics']) {
      const v = arg.keyed?.[key]
      if (v) collectTopicsFromArg(v, out, depth + 1)
    }
    for (const v of arg.values || []) collectTopicsFromArg(v, out, depth + 1)
    return out
  }
  if (arg.kind === 'call') {
    // 例如 []string{...} / kafka.TopicPartitions(...) 之类，继续扫参数
    for (const a of arg.args || []) collectTopicsFromArg(a, out, depth + 1)
    return out
  }
  if (arg.parts?.length) {
    const hasVal = arg.parts.some((p) => p.kind === 'literal' || p.kind === 'ref')
    if (hasVal) out.push(arg)
  }
  return out
}

export default {
  id: 'kafka',
  kind: 'messaging',
  hasClientTypes: true,
  setupFields: SETUP_FIELDS,

  matches(recv) {
    if (!recv) return false
    const imp = recv.importSource || recv.constructorCallee?.importSource || ''
    if (!imp) return false
    if (IMPORT_RE.test(imp)) return true
    return false
  },

  isClientType(recv) {
    return this.matches(recv)
  },

  classify(field) {
    if (PRODUCE.has(field)) return 'produces'
    if (CONSUME.has(field)) return 'consumes'
    return null
  },

  isAdmin(field) {
    return ADMIN_FIELDS.has(field)
  },

  isSetupField(field) {
    return SETUP_FIELDS.has(field)
  },

  setupTopics(args) {
    const out = []
    for (const a of args || []) collectTopicsFromArg(a, out)
    return out
  },
}
