package com.atlas.spi;

import org.junit.jupiter.api.Test;

import java.util.ServiceLoader;

import static org.junit.jupiter.api.Assertions.assertTrue;

class SpiDiscoveryTest {
    @Test
    void discoversLanguageAdaptersViaServiceLoader() {
        boolean found = false;
        for (LanguageAdapter a : ServiceLoader.load(LanguageAdapter.class)) {
            if ("fake".equals(a.id())) found = true;
        }
        assertTrue(found, "LanguageAdapter SPI should be discoverable via ServiceLoader");
    }
}
