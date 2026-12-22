package com.atlas.spi;

import com.atlas.spi.model.FactBatch;

public class FakeLangAdapter implements LanguageAdapter {
    @Override
    public String id() {
        return "fake";
    }

    @Override
    public boolean detect(ProjectContext ctx) {
        return true;
    }

    @Override
    public FactBatch parse(ProjectContext ctx) {
        return new FactBatch();
    }
}
