package hub

import "context"

// Bus 自定义消息总线封装（靠 AI 语义层识别为 mq producer）
type Bus struct{}

func (b *Bus) Emit(ctx context.Context, payload any) error {
	return b.push(ctx, "order.events", payload)
}

func (b *Bus) push(ctx context.Context, name string, payload any) error {
	return nil
}
