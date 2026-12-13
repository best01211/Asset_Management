package com.assetmanagement.app.ui

import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import com.assetmanagement.app.R

@DrawableRes
fun categoryArtwork(name: String): Int = when {
    listOf("식비", "식사", "음식", "외식", "카페", "커피", "배달").any { it in name } -> R.drawable.brand_food
    listOf("고정", "정기", "구독", "통신", "공과").any { it in name } -> R.drawable.brand_fixed
    listOf("교통", "차량", "주유").any { it in name } -> R.drawable.brand_transport
    listOf("쇼핑", "꾸밈", "의류", "미용").any { it in name } -> R.drawable.brand_shopping
    listOf("생활", "주거", "마트", "편의").any { it in name } -> R.drawable.brand_living
    listOf("여가", "문화", "취미").any { it in name } -> R.drawable.brand_leisure
    "여행" in name -> R.drawable.brand_travel
    listOf("자기개발", "교육", "학습").any { it in name } -> R.drawable.brand_education
    listOf("의료", "건강", "병원").any { it in name } -> R.drawable.brand_health
    listOf("선물", "경조").any { it in name } -> R.drawable.brand_gift
    listOf("금융", "세금", "보험").any { it in name } -> R.drawable.brand_finance
    else -> R.drawable.brand_other
}

@Composable
fun CategoryArtwork(name: String) {
    Image(painterResource(categoryArtwork(name)), null, Modifier.size(36.dp).clip(RoundedCornerShape(9.dp)))
}
