package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.List;

/**
 * Git 实现级变更：一个提交 + 它改到的文件（含重命名/复制）。
 */
public class CommitInfo {
    public String hash;
    public String author;
    public String date;
    public String subject;
    public List<FileChange> files = new ArrayList<>();

    public static class FileChange {
        public String path;
        public String status;
        public String oldPath;
    }
}
