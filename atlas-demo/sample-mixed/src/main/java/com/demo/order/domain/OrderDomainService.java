package com.demo.order.domain;

import com.demo.order.model.Order;
import org.springframework.stereotype.Service;

@Service
public class OrderDomainService {

    public void validate(Order order) {
        if (order == null) {
            throw new IllegalArgumentException("order is null");
        }
    }
}
