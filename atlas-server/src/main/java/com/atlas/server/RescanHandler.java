package com.atlas.server;

@FunctionalInterface
public interface RescanHandler {
    Object rescan() throws Exception;
}
