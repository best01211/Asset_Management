package com.assetmanagement.app.data

import org.junit.Assert.assertEquals
import org.junit.Test

class CategoryGroupsTest {
    private fun c(name: String, group: String?, groupOrder: Int?, order: Int?) = CategoryOption(name, name, group, groupOrder, order)

    @Test fun groupsAndCategoriesFollowTheWebOrder() {
        // The server sends categories sorted by name; the screen wants the owner's order.
        val grouped = groupCategories(listOf(
            c("택시", "교통", 50, 20), c("대중교통", "교통", 50, 10),
            c("카페·간식", "식비", 10, 20), c("외식", "식비", 10, 10),
            c("데이트", "관계", 20, 10),
        ))
        assertEquals(listOf("식비", "관계", "교통"), grouped.map { it.first })
        assertEquals(listOf("외식", "카페·간식"), grouped[0].second.map { it.name })
        assertEquals(listOf("대중교통", "택시"), grouped[2].second.map { it.name })
    }

    @Test fun anOlderServerWithoutOrderStillGroups() {
        val grouped = groupCategories(listOf(c("외식", "식비", null, null), c("미분류", null, null, null), c("배달", "식비", null, null)))
        assertEquals(listOf("기타", "식비"), grouped.map { it.first })
        assertEquals(listOf("배달", "외식"), grouped[1].second.map { it.name })
    }
}
