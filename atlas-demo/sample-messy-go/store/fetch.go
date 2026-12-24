package store

import "context"

// DAO 自定义存储封装（不依赖 gorm，靠 AI 语义层识别为 db 组件）
type DAO struct{}

func (d *DAO) Load(ctx context.Context) error {
	return d.fetchRows(ctx)
}

func (d *DAO) fetchRows(ctx context.Context) error {
	return nil
}
