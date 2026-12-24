package core

import (
	"context"

	"example.com/messy/hub"
	"example.com/messy/store"
)

func Process(ctx context.Context) error {
	var d store.DAO
	if err := d.Load(ctx); err != nil {
		return err
	}
	var b hub.Bus
	return b.Emit(ctx, nil)
}
