package beat

import (
	"context"
	"time"

	"example.com/messy/store"
)

// Boot 自定义定时任务（不是 robfig/cron，靠 AI 语义层识别为 scheduler 入口）
func Boot(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	go func() {
		for range ticker.C {
			Sweep(ctx)
		}
	}()
}

func Sweep(ctx context.Context) error {
	var d store.DAO
	return d.Load(ctx)
}
