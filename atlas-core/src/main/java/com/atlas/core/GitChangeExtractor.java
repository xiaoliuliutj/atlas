package com.atlas.core;

import com.atlas.spi.model.CommitInfo;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Git 实现级变更抽取：git log --name-status -M → CommitInfo 列表。
 * 项目不是 git 仓库或 git 不可用时返回空列表（不阻断扫描）。
 */
public class GitChangeExtractor {
    public static final String MARK = "__ATLAS__";
    private static final int MAX_COMMITS = 3000;

    public List<CommitInfo> collect(Path repo) {
        List<CommitInfo> commits = new ArrayList<>();
        if (repo == null || !Files.exists(repo.resolve(".git"))) return commits;
        String out;
        try {
            ProcessBuilder pb = new ProcessBuilder(
                    "git", "-C", repo.toString(), "-c", "core.quotepath=false",
                    "log", "--no-merges",
                    "-n" + MAX_COMMITS,
                    "--format=" + MARK + "%H%x1f%an%x1f%aI%x1f%s",
                    "--name-status", "-M");
            pb.redirectError(ProcessBuilder.Redirect.DISCARD);
            Process p = pb.start();
            try (InputStream in = p.getInputStream()) {
                out = new String(in.readAllBytes(), StandardCharsets.UTF_8);
            }
            p.waitFor();
        } catch (Exception e) {
            return commits;
        }
        CommitInfo cur = null;
        for (String raw : out.split("\\r?\\n")) {
            String line = raw.stripTrailing();
            if (line.isEmpty()) continue;
            if (line.startsWith(MARK)) {
                if (cur != null) commits.add(cur);
                String[] parts = line.substring(MARK.length()).split("\u001f", -1);
                cur = new CommitInfo();
                cur.hash = parts.length > 0 ? parts[0] : "";
                cur.author = parts.length > 1 ? parts[1] : "";
                cur.date = parts.length > 2 ? parts[2] : "";
                cur.subject = parts.length > 3 ? parts[3] : "";
                continue;
            }
            if (cur == null) continue;
            String[] parts = line.split("\t");
            if (parts.length < 2) continue;
            String status = parts[0];
            CommitInfo.FileChange fc = new CommitInfo.FileChange();
            if ((status.startsWith("R") || status.startsWith("C")) && parts.length >= 3) {
                fc.status = status.substring(0, 1);
                fc.oldPath = norm(parts[1]);
                fc.path = norm(parts[2]);
            } else {
                fc.status = status.isEmpty() ? "M" : status.substring(0, 1);
                fc.path = norm(parts[1]);
                fc.oldPath = "";
            }
            cur.files.add(fc);
        }
        if (cur != null) commits.add(cur);
        return commits;
    }

    /** 判断一个提交是否改到了某个文件（含 rename 前的旧路径）。 */
    public static boolean touches(CommitInfo c, String file) {
        if (c == null || c.files == null || file == null) return false;
        for (CommitInfo.FileChange f : c.files) {
            if (file.equals(f.path) || file.equals(f.oldPath)) return true;
        }
        return false;
    }

    private static String norm(String p) {
        return p == null ? "" : p.replace('\\', '/');
    }
}
