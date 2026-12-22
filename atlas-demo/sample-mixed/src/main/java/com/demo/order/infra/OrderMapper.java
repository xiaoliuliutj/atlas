package com.demo.order.infra;

import com.demo.order.model.Order;
import org.apache.ibatis.annotations.Mapper;

@Mapper
public interface OrderMapper {

    int insert(Order order);

    Order selectById(Long id);

    int markPaid(String orderId);

    int closeExpired();
}
