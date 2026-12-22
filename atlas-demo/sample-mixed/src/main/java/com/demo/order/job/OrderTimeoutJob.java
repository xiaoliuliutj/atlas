package com.demo.order.job;

import com.demo.order.infra.OrderMapper;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
public class OrderTimeoutJob {

    private final OrderMapper orderMapper;

    public OrderTimeoutJob(OrderMapper orderMapper) {
        this.orderMapper = orderMapper;
    }

    @Scheduled(cron = "0 */5 * * * ?")
    public void closeTimeoutOrders() {
        orderMapper.closeExpired();
    }
}
