package web

import (
	"context"

	"example.com/messy/core"
)

type Mux struct{}

func (m *Mux) Handle(method, path string, handler any) {}

// Setup 路由注册（非标准目录、非标准命名，靠 AI 语义层标注）
func Setup(m *Mux) {
	m.Handle("GET", "/orders", ListOrders)
}

func ListOrders(ctx context.Context) error {
	return core.Process(ctx)
}
