package com.atlas.spi.model;

public class Evidence {
    public String file;
    public int line;
    public String rule;
    public String detail;

    public Evidence() {
    }

    public Evidence(String file, int line, String rule, String detail) {
        this.file = file;
        this.line = line;
        this.rule = rule;
        this.detail = detail;
    }
}
