package com.atlas.spi.model;

public class FileFact {
    public String path;
    public String lang;
    public boolean parsed;
    public String reason;

    public FileFact() {
    }

    public FileFact(String path, String lang, boolean parsed, String reason) {
        this.path = path;
        this.lang = lang;
        this.parsed = parsed;
        this.reason = reason;
    }
}
