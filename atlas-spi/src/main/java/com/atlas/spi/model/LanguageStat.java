package com.atlas.spi.model;

public class LanguageStat {
    public String lang;
    public int files;
    public int parsed;
    public int unparsed;

    public LanguageStat() {
    }

    public LanguageStat(String lang, int files, int parsed, int unparsed) {
        this.lang = lang;
        this.files = files;
        this.parsed = parsed;
        this.unparsed = unparsed;
    }
}
