package com.atlas.contract;

public class ApiResponse<T> {
    public String v = "0";
    public T data;

    public ApiResponse() {
    }

    public ApiResponse(T data) {
        this.data = data;
    }
}
